import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import LibraryChange from '../../database/models/LibraryChange';
import { LibraryChangeQuerySchema } from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeDetail,
  LibraryChangeEntry,
  LibraryChangeKind,
} from '../../../shared/validation/LibraryChange';
import { conflict } from './changeKinds';
import {
  ENTRY_COLUMNS,
  STATUSES,
  entryOf,
  findChange,
  pendingChange,
  publishChange,
} from './changes';
import type { EntryRow } from './changes';
import { LibraryError } from './errors';

/*
 * What an agent sees and withdraws of its own Library change requests (list_library_changes,
 * read_library_change, withdraw_library_change; sessions/hubLibraryWrite.ts): the requests its
 * write and delete tools filed, so every kind but a git action, an SSH access request and a toolchain
 * request, which have tools of their own. "Its own" is the proposing agent, whichever session filed the request;
 * another agent's request, or another user's, is never shown. Reads and decisions go through
 * changes.ts, so a request looks the same here as in the owner's Inbox.
 *
 * Withdrawing sets the status the owner's switches already use for a request taken back
 * (withdrawn, decidedAt now, a note saying who), so the Inbox lists it as decided and Withdrawn,
 * approving it is refused as for any decided request, and the item is never touched. It frees the
 * request's place under the cap on pending requests. Only a pending request can be withdrawn.
 */
export const OWN_CHANGE_KINDS = [
  'agent',
  'rule',
  'runbook',
  'role',
  'project',
  'org',
] as const satisfies ReadonlyArray<LibraryChangeKind>;
export const OWN_LIST_LIMIT = 50;
export const OWN_WITHDRAWN_NOTE = 'Withdrawn by the agent that proposed it.';

const isOwnKind = (kind: LibraryChangeKind): boolean =>
  (OWN_CHANGE_KINDS as ReadonlyArray<string>).includes(kind);

export interface OwnCaller {
  userId: number;
  agentId: number;
}

// O(OWN_LIST_LIMIT) rows, one query: the agent's own requests, newest first, `more` when cut.
export const findOwnChanges = async (
  { userId, agentId }: OwnCaller,
  query: unknown,
): Promise<{ entries: Array<LibraryChangeEntry>; more: boolean }> => {
  const { status } = v.parse(LibraryChangeQuerySchema, query ?? {});
  const rows = await sequelize.query<EntryRow>(
    `SELECT ${ENTRY_COLUMNS}
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."proposerAgentId" = :agentId
       AND "c"."kind" IN (:kinds) AND "c"."status" IN (:statuses)
     ORDER BY "c"."createdAt" DESC, "c"."id" DESC
     LIMIT :limit`,
    {
      replacements: {
        userId,
        agentId,
        kinds: [...OWN_CHANGE_KINDS],
        statuses: [...STATUSES[status]],
        limit: OWN_LIST_LIMIT + 1,
      },
      type: QueryTypes.SELECT,
    },
  );
  return {
    entries: rows.slice(0, OWN_LIST_LIMIT).map(entryOf),
    more: rows.length > OWN_LIST_LIMIT,
  };
};

// Refuses, naming why, unless the request exists and is one of the agent's own library changes.
const assertOwn = (
  { userId, agentId }: OwnCaller,
  row: Pick<LibraryChange, 'userId' | 'kind' | 'proposerAgentId'> | null,
  id: number,
): void => {
  if (row === null || row.userId !== userId) {
    throw new LibraryError(`No such change ${id}`, 'notFound');
  }
  if (!isOwnKind(row.kind)) {
    throw conflict(
      `Change ${id} is a ${row.kind} request, not a library change, so these tools do not cover it.`,
    );
  }
  if (row.proposerAgentId !== agentId) {
    throw conflict(
      `Change ${id} was proposed by another agent. You can see and withdraw only your own.`,
    );
  }
};

// One of the agent's own requests whole, with the proposed fields.
export const findOwnChange = async (
  caller: OwnCaller,
  id: number,
): Promise<LibraryChangeDetail> => {
  assertOwn(caller, await LibraryChange.findOne({ where: { id, userId: caller.userId } }), id);
  return findChange(caller.userId, id);
};

// Withdraws one of the agent's own pending requests; a decided one is refused, naming how.
export const withdrawOwnChange = async (
  caller: OwnCaller,
  id: number,
): Promise<LibraryChangeDetail> => {
  await sequelize.transaction(async (transaction) => {
    const row = await LibraryChange.findOne({
      where: { id, userId: caller.userId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    assertOwn(caller, row, id);
    await pendingChange(caller.userId, id, transaction);
    await LibraryChange.update(
      {
        status: 'withdrawn',
        inChat: false,
        decidedAt: new Date(),
        decisionNote: OWN_WITHDRAWN_NOTE,
      },
      { where: { id, userId: caller.userId }, transaction },
    );
  });
  await publishChange(caller.userId, id);
  return findChange(caller.userId, id);
};
