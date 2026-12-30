import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';

export interface Contributor {
  agentId: number | null;
  sessionId: string | null;
}

type Lineages = Map<string, Set<string>>;

const lineagesOf = async (
  userId: number,
  sessionIds: ReadonlyArray<string>,
  transaction: Transaction,
): Promise<Lineages> => {
  const lineages: Lineages = new Map(sessionIds.map((id) => [id, new Set([id])]));
  if (sessionIds.length === 0) return lineages;
  const rows = await sequelize.query<{ root: string; id: string }>(
    `WITH RECURSIVE "link" ("fromId", "toId") AS (
       SELECT "id", "replacedBySessionId" FROM "sessions"
       WHERE "userId" = :userId AND "replacedBySessionId" IS NOT NULL
       UNION
       SELECT "replacesSessionId", "id" FROM "sessions"
       WHERE "userId" = :userId AND "replacesSessionId" IS NOT NULL
     ), "lineage" ("root", "id") AS (
       SELECT "id", "id" FROM "sessions" WHERE "userId" = :userId AND "id" IN (:sessionIds)
       UNION
       SELECT "lineage"."root",
              CASE WHEN "link"."fromId" = "lineage"."id" THEN "link"."toId" ELSE "link"."fromId" END
       FROM "lineage" JOIN "link" ON "link"."fromId" = "lineage"."id" OR "link"."toId" = "lineage"."id"
     )
     SELECT "root", "id" FROM "lineage"`,
    { replacements: { userId, sessionIds: [...sessionIds] }, type: QueryTypes.SELECT, transaction },
  );
  for (const { root, id } of rows) lineages.get(root)?.add(id);
  return lineages;
};

const intersects = (first: ReadonlySet<string>, second: ReadonlySet<string>): boolean =>
  [...first].some((id) => second.has(id));

export const sameJobAuthors = async (
  userId: number,
  proposer: Contributor,
  authors: ReadonlyArray<Contributor>,
  transaction: Transaction,
): Promise<Set<number>> => {
  const same = new Set<number>();
  authors.forEach((author, position) => {
    if (proposer.agentId !== null && proposer.agentId === author.agentId) same.add(position);
  });
  const sessionIds = [
    ...new Set(
      [proposer, ...authors].flatMap(({ sessionId }) => (sessionId === null ? [] : [sessionId])),
    ),
  ];
  if (proposer.sessionId === null || sessionIds.length < 2) return same;
  const own = await lineagesOf(userId, sessionIds, transaction);
  const members = [...new Set([...own.values()].flatMap((lineage) => [...lineage]))];
  const dispatchers = new Map<string, Set<string>>();
  const dispatcherRows = await sequelize.query<{ id: string; parentSessionId: string }>(
    `SELECT "id", "parentSessionId" FROM "sessions"
     WHERE "userId" = :userId AND "id" IN (:members) AND "parentSessionId" IS NOT NULL
       AND NOT "handedOver"`,
    { replacements: { userId, members }, type: QueryTypes.SELECT, transaction },
  );
  for (const { id, parentSessionId } of dispatcherRows) {
    dispatchers.set(id, (dispatchers.get(id) ?? new Set()).add(parentSessionId));
  }
  const parentIds = new Set(dispatcherRows.map(({ parentSessionId }) => parentSessionId));
  const parentLineages = await lineagesOf(userId, [...parentIds], transaction);
  const dispatchersOf = (sessionId: string): Set<string> => {
    const found = new Set<string>();
    for (const member of own.get(sessionId) ?? []) {
      for (const parent of dispatchers.get(member) ?? []) {
        for (const id of parentLineages.get(parent) ?? [parent]) found.add(id);
      }
    }
    return found;
  };
  const proposerOwn = own.get(proposer.sessionId) ?? new Set([proposer.sessionId]);
  const proposerDispatchers = dispatchersOf(proposer.sessionId);
  authors.forEach((author, position) => {
    if (author.sessionId === null) return;
    const authorOwn = own.get(author.sessionId) ?? new Set([author.sessionId]);
    const authorDispatchers = dispatchersOf(author.sessionId);
    if (
      intersects(proposerOwn, authorOwn) ||
      intersects(proposerDispatchers, authorOwn) ||
      intersects(proposerOwn, authorDispatchers) ||
      intersects(proposerDispatchers, authorDispatchers)
    ) {
      same.add(position);
    }
  });
  return same;
};
