import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type LibraryChange from '../../database/models/LibraryChange';
import {
  LibraryChangeQuerySchema,
  readableChangeFields,
} from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeDetail,
  LibraryChangeEntry,
  LibraryChangeFields,
  LibraryDeleteImpact,
} from '../../../shared/validation/LibraryChange';
import { authorsOf } from './changeAuthors';
import { isFoldable, reapplyForApproval } from './changeFold';
import { specs } from './changeKinds';
import { LibraryError } from './errors';
import { publishRowUpdated } from './rowUpdated';

/*
 * Reading Library change requests and pushing them (changes.ts has what they are and the decisions;
 * changePropose.ts the proposing): the Inbox list (findChanges), one request whole with the item as
 * it is now (findChange), a request as its entry with its authors (entriesOf, findEntry), and
 * publishChange, which pushes an entry to the owner's clients as a rowUpdated libraryChange.
 * findChange also says why approving the pending request would not apply it right now (`blocker`),
 * read as an approval would judge it, with no write.
 */

export const ENTRY_COLUMNS = `"c"."id", "c"."kind", "c"."operation", "c"."targetId",
  COALESCE("c"."base"->>'name', "c"."proposed"->>'name') AS "targetName",
  "c"."proposerAgentId", "a"."name" AS "proposerAgentName", "c"."proposerSessionId", "c"."reason",
  "c"."status", "c"."changedFields", "c"."decisionNote", "c"."applyError", "c"."createdAt",
  "c"."decidedAt", "c"."replacedById", "c"."inChat", "c"."held", "c"."clash", "c"."openedAt",
  GREATEST("c"."createdAt", (SELECT max("w"."createdAt") FROM "libraryChangeAuthors" AS "w"
    WHERE "w"."changeId" = "c"."id" AND "w"."userId" = "c"."userId")) AS "revisedAt"`;

export type EntryRow = Omit<
  LibraryChangeEntry,
  'createdAt' | 'decidedAt' | 'authors' | 'clash' | 'revisedAt' | 'updated'
> & {
  createdAt: Date;
  revisedAt: Date;
  openedAt: Date | null;
  decidedAt: Date | null;
  clash: { text: string; since: string; redoable: boolean } | null;
};

// O(rows) after one query for their authors: the rows as entries, each with its authors and, for a
// card with a clash, the authors it was sent back to.
export const entriesOf = async (
  userId: number,
  rows: ReadonlyArray<EntryRow>,
): Promise<Array<LibraryChangeEntry>> => {
  const authors = await authorsOf(
    userId,
    rows.map(({ id }) => id),
  );
  return rows.map(({ createdAt, revisedAt, openedAt, decidedAt, clash, ...row }) => {
    const own = authors.get(row.id) ?? [];
    return {
      ...row,
      createdAt: createdAt.toISOString(),
      revisedAt: revisedAt.toISOString(),
      updated: own.length > 1 && (openedAt === null || openedAt < revisedAt),
      decidedAt: decidedAt?.toISOString() ?? null,
      authors: own,
      clash:
        clash === null
          ? null
          : {
              ...clash,
              beingUpdatedBy: [
                ...new Set(
                  own.flatMap(({ asked, agentName }) =>
                    asked && agentName !== null ? [agentName] : [],
                  ),
                ),
              ],
            },
    };
  });
};

export const STATUSES = {
  pending: ['pending'],
  decided: ['approved', 'rejected', 'replaced', 'withdrawn'],
  all: ['pending', 'approved', 'rejected', 'replaced', 'withdrawn'],
} as const;

// The user's requests, the latest written to first; status picks pending (the default), decided, or all.
export const findChanges = async (
  userId: number,
  query: unknown,
): Promise<Array<LibraryChangeEntry>> => {
  const { status } = v.parse(LibraryChangeQuerySchema, query ?? {});
  const rows = await sequelize.query<EntryRow>(
    `SELECT ${ENTRY_COLUMNS}
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."status" IN (:statuses) AND NOT "c"."inChat"
       AND NOT "c"."held"
     ORDER BY "revisedAt" DESC, "c"."id" DESC`,
    { replacements: { userId, statuses: [...STATUSES[status]] }, type: QueryTypes.SELECT },
  );
  return entriesOf(userId, rows);
};

export type DetailRow = EntryRow & {
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
};

export const detailRow = async (userId: number, id: number): Promise<DetailRow> => {
  const [row] = await sequelize.query<DetailRow>(
    `SELECT ${ENTRY_COLUMNS}, "c"."base", "c"."proposed"
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."id" = :id`,
    { replacements: { userId, id }, type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new LibraryError('No such change', 'notFound');
  return {
    ...row,
    base: readableChangeFields(row.base),
    proposed: readableChangeFields(row.proposed),
  };
};

export const findEntry = async (userId: number, id: number): Promise<LibraryChangeEntry> => {
  const { base: _base, proposed: _proposed, ...entry } = await detailRow(userId, id);
  const [entryWithAuthors] = await entriesOf(userId, [entry]);
  if (entryWithAuthors === undefined) throw new LibraryError('No such change', 'notFound');
  return entryWithAuthors;
};

export type Decidable = Pick<
  LibraryChange,
  'id' | 'kind' | 'operation' | 'targetId' | 'base' | 'proposed'
>;

/*
 * Why approving a request of a kind that is not folded (a git action, an SSH access request, a
 * toolchain request) is refused now, or null: the kind's own refusal, or a name it asks for that
 * another item of the owner's has. A request of a folded kind is judged by reapplyForApproval.
 */
export const refusalOf = async (
  userId: number,
  change: Decidable,
  transaction?: Transaction,
): Promise<string | null> => {
  const spec = specs[change.kind];
  const own = await spec.refusal?.(userId, change.proposed);
  if (own !== undefined && own !== null) return own;
  const { name } = change.proposed;
  if (await spec.nameTaken(userId, name, change.targetId, transaction)) {
    return `You already have another ${change.kind} named ${name}.`;
  }
  return null;
};

export const currentOf = async (
  userId: number,
  change: Decidable,
  transaction?: Transaction,
): Promise<LibraryChangeFields | null> =>
  change.targetId === null
    ? null
    : specs[change.kind].current(userId, change.targetId, transaction, transaction !== undefined);

// Why approving the pending request would not apply it right now, or null. A request of a folded
// kind is read as an approval would judge it (no write: a transaction only to read inside); the
// others by their own refusal.
const blockerOf = async (
  userId: number,
  row: DetailRow,
  current: LibraryChangeFields | null,
): Promise<string | null> => {
  if (row.status !== 'pending' || row.clash !== null) return null;
  if (!isFoldable(row.kind)) return refusalOf(userId, row);
  return sequelize.transaction(async (transaction) => {
    const outcome = await reapplyForApproval(
      { userId, kind: row.kind, operation: row.operation, targetId: row.targetId, transaction },
      row,
      current,
    );
    return 'clash' in outcome ? outcome.clash : null;
  });
};

// One request whole, with the item as it is now and why approving it would not apply it now (blocker).
export const findChange = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  const row = await detailRow(userId, id);
  const current = await currentOf(userId, row);
  const blocker = await blockerOf(userId, row, current);
  const standing =
    row.status === 'pending' && row.kind === 'sshAccess'
      ? ((await specs.sshAccess.standing?.(userId, row.proposed)) ?? null)
      : null;
  const impact: LibraryDeleteImpact | null =
    row.operation === 'delete' && current !== null && row.targetId !== null
      ? await specs[row.kind].impact(userId, row.targetId)
      : null;
  const { base, proposed, ...entry } = row;
  const [shown] = await entriesOf(userId, [entry]);
  // the row's kind decides which field set base, proposed and current are; SQL cannot say so
  return {
    ...shown,
    base,
    proposed,
    current: standing ?? current,
    // kept until the client stops reading it: only a kind that is not folded can be stale now
    stale: blocker !== null && !isFoldable(row.kind),
    blocker,
    impact,
  } as LibraryChangeDetail;
};

export const findChangeForOwner = async (
  userId: number,
  id: number,
): Promise<LibraryChangeDetail> => {
  const entry = await findEntry(userId, id);
  if (entry.held) throw new LibraryError('No such change', 'notFound');
  return findChange(userId, id);
};

export const publishChange = async (userId: number, id: number): Promise<void> => {
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'libraryChange',
    row: await findEntry(userId, id),
  });
};
