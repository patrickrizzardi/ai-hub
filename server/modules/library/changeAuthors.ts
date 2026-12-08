import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  LibraryChangeAuthor,
  LibraryChangeFields,
} from '../../../shared/validation/LibraryChange';

/*
 * Who contributed to a Library change request (libraryChangeAuthors, migration 143): one row per
 * proposal that created the card or was folded into it, oldest first. libraryChanges' own proposer
 * columns hold the latest author's. A row's `askedAt` is set once the hub has sent that author's
 * session the card back to redo (changes.ts, sessions/changeDecisions.ts) and cleared when the card
 * is taken up again. Every query is bound to the user.
 */

/*
 * What one author's write proposed, on its own (libraryChangeAuthors."entry", migration 145): the item
 * as the author read it (null for a create), the item with only its fields applied, and the names of
 * the fields it set (null: every field). A replace rebuilds the card from these (changeReplace.ts).
 */
export interface AuthorEntry {
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  given: Array<string> | null;
}

export interface AuthorRow {
  agentId: number | null;
  sessionId: string | null;
  reason: string;
  // null for a contribution that is never rebuilt: a delete
  entry?: AuthorEntry | null;
  // when it was written, for a contribution copied to a replacing request; left out: now
  createdAt?: Date;
}

export const addAuthor = async (
  userId: number,
  changeId: number,
  author: AuthorRow,
  transaction: Transaction,
): Promise<void> => {
  const { entry, createdAt, ...who } = author;
  await sequelize.query(
    `INSERT INTO "libraryChangeAuthors" ("userId", "changeId", "proposerAgentId", "proposerSessionId", "reason", "entry", "createdAt")
     VALUES (:userId, :changeId, :agentId, :sessionId, :reason, :entry::jsonb, COALESCE(:createdAt::timestamptz, now()))`,
    {
      replacements: {
        userId,
        changeId,
        ...who,
        createdAt: createdAt?.toISOString() ?? null,
        entry: entry === undefined || entry === null ? null : JSON.stringify(entry),
      },
      type: QueryTypes.INSERT,
      transaction,
    },
  );
};

interface AuthorQueryRow {
  changeId: number;
  agentId: number | null;
  agentName: string | null;
  sessionId: string | null;
  reason: string;
  createdAt: Date;
  askedAt: Date | null;
}

// O(authors of the given requests), one query: each request's authors, oldest first.
export const authorsOf = async (
  userId: number,
  changeIds: ReadonlyArray<number>,
): Promise<Map<number, Array<LibraryChangeAuthor>>> => {
  const authors = new Map<number, Array<LibraryChangeAuthor>>();
  if (changeIds.length === 0) return authors;
  const rows = await sequelize.query<AuthorQueryRow>(
    `SELECT "u"."changeId", "u"."proposerAgentId" AS "agentId", "a"."name" AS "agentName",
       "u"."proposerSessionId" AS "sessionId", "u"."reason", "u"."createdAt", "u"."askedAt"
     FROM "libraryChangeAuthors" AS "u" LEFT JOIN "agents" AS "a" ON "a"."id" = "u"."proposerAgentId"
     WHERE "u"."userId" = :userId AND "u"."changeId" IN (:changeIds)
     ORDER BY "u"."id"`,
    { replacements: { userId, changeIds: [...changeIds] }, type: QueryTypes.SELECT },
  );
  for (const { changeId, createdAt, askedAt, ...row } of rows) {
    const list = authors.get(changeId) ?? [];
    list.push({ ...row, createdAt: createdAt.toISOString(), asked: askedAt !== null });
    authors.set(changeId, list);
  }
  return authors;
};

// How many writes the request has had: one author row per write, never removed while it stands,
// so the count is the card's revision (the approval's pin, changes.ts). O(authors).
export const countAuthors = async (
  userId: number,
  changeId: number,
  transaction: Transaction,
): Promise<number> => {
  const [row] = await sequelize.query<{ n: number }>(
    `SELECT count(*) AS "n" FROM "libraryChangeAuthors"
     WHERE "userId" = :userId AND "changeId" = :changeId`,
    { replacements: { userId, changeId }, type: QueryTypes.SELECT, transaction },
  );
  return row?.n ?? 0;
};

// Whether the agent contributed to the request.
export const isAuthor = async (
  userId: number,
  changeId: number,
  agentId: number | null,
  transaction: Transaction,
): Promise<boolean> =>
  agentId !== null &&
  (
    await sequelize.query(
      `SELECT 1 FROM "libraryChangeAuthors"
       WHERE "userId" = :userId AND "changeId" = :changeId AND "proposerAgentId" = :agentId LIMIT 1`,
      { replacements: { userId, changeId, agentId }, type: QueryTypes.SELECT, transaction },
    )
  ).length > 0;

// The names of the request's authors that still exist, each once, in the order they first wrote.
export const authorNames = async (userId: number, changeId: number): Promise<Array<string>> => {
  const authors = (await authorsOf(userId, [changeId])).get(changeId) ?? [];
  return [...new Set(authors.flatMap(({ agentName }) => (agentName === null ? [] : [agentName])))];
};

// The names of the given agents that still exist, in the order given. O(agents), one query.
export const agentNamesOf = async (
  userId: number,
  agentIds: ReadonlyArray<number>,
  transaction: Transaction,
): Promise<Array<string>> => {
  if (agentIds.length === 0) return [];
  const rows = await sequelize.query<{ id: number; name: string }>(
    `SELECT "id", "name" FROM "agents" WHERE "userId" = :userId AND "id" IN (:agentIds)`,
    { replacements: { userId, agentIds: [...agentIds] }, type: QueryTypes.SELECT, transaction },
  );
  const nameOf = new Map(rows.map(({ id, name }) => [id, name]));
  return agentIds.flatMap((agentId) => nameOf.get(agentId) ?? []);
};

// How many pending requests the agent has written to, which is what the cap on an agent counts.
export const countPendingAuthored = async (
  userId: number,
  agentId: number,
  transaction: Transaction,
): Promise<number> => {
  const [row] = await sequelize.query<{ n: number }>(
    `SELECT count(DISTINCT "u"."changeId") AS "n"
     FROM "libraryChangeAuthors" AS "u"
     JOIN "libraryChanges" AS "c" ON "c"."id" = "u"."changeId" AND "c"."userId" = "u"."userId"
     WHERE "u"."userId" = :userId AND "u"."proposerAgentId" = :agentId AND "c"."status" = 'pending'`,
    { replacements: { userId, agentId }, type: QueryTypes.SELECT, transaction },
  );
  return row?.n ?? 0;
};

// The card is no longer being redone: nobody is marked as asked.
export const clearAsked = async (
  userId: number,
  changeId: number,
  transaction: Transaction,
): Promise<void> => {
  await sequelize.query(
    `UPDATE "libraryChangeAuthors" SET "askedAt" = NULL
     WHERE "userId" = :userId AND "changeId" = :changeId AND "askedAt" IS NOT NULL`,
    { replacements: { userId, changeId }, type: QueryTypes.UPDATE, transaction },
  );
};

// Marks the authors whose session the hub sent the card to as asked.
export const markAsked = async (
  userId: number,
  changeId: number,
  sessionIds: ReadonlyArray<string>,
): Promise<void> => {
  if (sessionIds.length === 0) return;
  await sequelize.query(
    `UPDATE "libraryChangeAuthors" SET "askedAt" = now()
     WHERE "userId" = :userId AND "changeId" = :changeId AND "proposerSessionId" IN (:sessionIds)`,
    {
      replacements: { userId, changeId, sessionIds: [...sessionIds] },
      type: QueryTypes.UPDATE,
    },
  );
};

export interface StoredAuthor extends AuthorRow {
  id: number;
  entry: AuthorEntry | null;
  createdAt: Date;
}

// O(authors): the request's author rows with the entry each wrote, oldest first.
export const storedAuthorsOf = async (
  userId: number,
  changeId: number,
  transaction: Transaction,
): Promise<Array<StoredAuthor>> =>
  sequelize.query<StoredAuthor>(
    `SELECT "id", "proposerAgentId" AS "agentId", "proposerSessionId" AS "sessionId", "reason", "entry", "createdAt"
     FROM "libraryChangeAuthors" WHERE "userId" = :userId AND "changeId" = :changeId ORDER BY "id"`,
    { replacements: { userId, changeId }, type: QueryTypes.SELECT, transaction },
  );
