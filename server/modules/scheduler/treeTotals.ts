import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';

/*
 * What a scheduled run cost across its whole dispatch tree: the root session and every session
 * below it through parentSessionId. Sessions are counted (one agent dispatched twice counts twice).
 * Tokens are every kind the usage rows carry (input, output, cache read, cache creation); the peak
 * is the largest contextTokens any one session of the tree reached, with that session's agent and
 * context window. It sits beside sessions.ts' TREE_SQL, which sums the cost of one root for the
 * session view; this one takes many roots at once and sums tokens too.
 */

export interface TreeTotals {
  agentCount: number;
  totalTokens: number;
  costMicros: number;
  peakContextTokens: number | null;
  peakContextWindow: number | null;
  peakContextAgentName: string | null;
}

interface TotalsRow extends TreeTotals {
  root: string;
}

/*
 * `down` pairs every root with each session under it, itself included. UNION, not UNION ALL, so a
 * cycle someone wrote into the table by hand ends the walk, as in sessions.ts. Every join carries
 * the user, so another user's session is never read.
 */
const TOTALS_SQL = `
WITH RECURSIVE "down" ("root", "id") AS (
  SELECT "id", "id" FROM "sessions" WHERE "id" IN (:rootIds) AND "userId" = :userId
  UNION
  SELECT "down"."root", "s"."id" FROM "sessions" AS "s"
  JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
), "spend" AS (
  SELECT "down"."root", "down"."id",
    COALESCE(sum("u"."inputTokens" + "u"."outputTokens" + "u"."cacheReadTokens"
      + "u"."cacheCreationTokens"), 0)::bigint AS "tokens",
    COALESCE(sum("u"."costMicros"), 0)::bigint AS "cost"
  FROM "down" LEFT JOIN "usage" AS "u" ON "u"."sessionId" = "down"."id"
  GROUP BY "down"."root", "down"."id"
), "peak" AS (
  SELECT DISTINCT ON ("down"."root") "down"."root", "s"."contextTokens", "s"."contextWindow",
    "a"."name" AS "agentName"
  FROM "down"
  JOIN "sessions" AS "s" ON "s"."id" = "down"."id"
  LEFT JOIN "agents" AS "a" ON "a"."id" = "s"."agentId" AND "a"."userId" = "s"."userId"
  WHERE "s"."contextTokens" IS NOT NULL
  ORDER BY "down"."root", "s"."contextTokens" DESC, "s"."id"
)
SELECT "spend"."root" AS "root", count(*)::int AS "agentCount",
  sum("spend"."tokens")::bigint AS "totalTokens", sum("spend"."cost")::bigint AS "costMicros",
  max("peak"."contextTokens") AS "peakContextTokens", max("peak"."contextWindow") AS "peakContextWindow",
  max("peak"."agentName") AS "peakContextAgentName"
FROM "spend" LEFT JOIN "peak" ON "peak"."root" = "spend"."root"
GROUP BY "spend"."root"`;

/**
 * The totals of each root's tree, by root session id; a root that is not the user's, or does not
 * exist, is left out. One query for all the roots: O(sessions in the trees + usage rows) time.
 */
export const treeTotals = async (
  userId: number,
  rootIds: ReadonlyArray<string>,
  // reads inside this transaction, so a caller sees its own uncommitted writes
  transaction?: Transaction,
): Promise<Map<string, TreeTotals>> => {
  if (rootIds.length === 0) return new Map();
  const rows = await sequelize.query<TotalsRow>(TOTALS_SQL, {
    replacements: { rootIds: [...rootIds], userId },
    type: QueryTypes.SELECT,
    ...(transaction === undefined ? {} : { transaction }),
  });
  return new Map(rows.map(({ root, ...totals }) => [root, totals]));
};

// Every session id of the root's tree, the root included; empty when the root is not the user's.
export const treeSessionIds = async (userId: number, rootId: string): Promise<Array<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "down" AS (
       SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
       UNION
       SELECT "s"."id" FROM "sessions" AS "s"
       JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
     ) SELECT "id" FROM "down"`,
    { replacements: { rootId, userId }, type: QueryTypes.SELECT },
  );
  return rows.map(({ id }) => id);
};
