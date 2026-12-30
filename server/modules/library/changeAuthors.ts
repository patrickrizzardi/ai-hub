import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  LibraryChangeAuthor,
  LibraryChangeFields,
} from '../../../shared/validation/LibraryChange';

export interface AuthorEntry {
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  given: Array<string> | null;
}

export interface AuthorRow {
  agentId: number | null;
  sessionId: string | null;
  reason: string;
  entry?: AuthorEntry | null;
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

export const authorNames = async (userId: number, changeId: number): Promise<Array<string>> => {
  const authors = (await authorsOf(userId, [changeId])).get(changeId) ?? [];
  return [...new Set(authors.flatMap(({ agentName }) => (agentName === null ? [] : [agentName])))];
};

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
