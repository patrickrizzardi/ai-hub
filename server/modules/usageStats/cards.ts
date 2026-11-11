import { TOKENS } from './sql';

/*
 * SQL the Quality and Waiting tabs share (shared/validation/UsageCards.ts): which account a card belongs to, what its workers spent on it, and who its workers
 * are. Binds as sql.ts: $1 the user and $4 the page's account.
 */

/*
 * CTEs over the cards of `cards` (a CTE with a "taskId" column, the user's cards), yielding:
 *  - "cw"  each usage row a worker session wrote while it held one of those cards in inProgress:
 *          the session moved the card into inProgress (taskEvents) at or before the row, and the
 *          card's next event came after it, as the Tasks lens attributes rows (attribution.ts
 *          ATTRIBUTED). Columns id, taskId, sessionId, accountId, tokens. A row inside intervals of
 *          two cards goes to the one whose interval started last, and every inProgress interval of
 *          the sessions is weighed, on whatever card, so a row is never given to two cards.
 *  - "ca"  each card's account: the one holding most of "cw"'s tokens on it (the lowest id on a
 *          tie), else the user's default account (null when the user has none).
 * Only the sessions that worked these cards are read, through the usage table's sessionId index.
 */
export const cardWork = (cards: string): string =>
  `"cw_s" AS (
     SELECT DISTINCT e."actorSessionId" AS "sessionId" FROM "taskEvents" e
      WHERE e."userId" = $1 AND e."toStatus" = 'inProgress' AND e."actorSessionId" IS NOT NULL
        AND e."taskId" IN (SELECT "taskId" FROM ${cards})),
   "cw_m" AS (
     SELECT m."taskId", m."actorSessionId", m."at", m."until" FROM (
       SELECT e."taskId", e."actorSessionId", e."toStatus", e."at",
              lead(e."at") OVER (PARTITION BY e."taskId" ORDER BY e."at", e."id") AS "until"
         FROM "taskEvents" e
        WHERE e."userId" = $1
          AND e."taskId" IN (
            SELECT x."taskId" FROM "taskEvents" x JOIN "cw_s" ON "cw_s"."sessionId" = x."actorSessionId"
             WHERE x."userId" = $1 AND x."toStatus" = 'inProgress')) m
      WHERE m."toStatus" = 'inProgress' AND m."actorSessionId" IN (SELECT "sessionId" FROM "cw_s")),
   "cw" AS (
     SELECT DISTINCT ON (u."id") u."id", m."taskId", u."sessionId", u."accountId",
            ${TOKENS} AS "tokens"
       FROM "cw_m" m
       JOIN "usage" u ON u."sessionId" = m."actorSessionId" AND u."createdAt" >= m."at"
        AND (m."until" IS NULL OR u."createdAt" < m."until")
      ORDER BY u."id", m."at" DESC),
   "cw_a" AS (
     SELECT DISTINCT ON (y."taskId") y."taskId", y."accountId"
       FROM (SELECT w."taskId", w."accountId", sum(w."tokens") AS "tokens"
               FROM "cw" w GROUP BY 1, 2) y
      ORDER BY y."taskId", y."tokens" DESC, y."accountId"),
   "ca" AS (
     SELECT c."taskId",
            coalesce(a."accountId",
                     (SELECT x."id" FROM "accounts" x WHERE x."userId" = $1 AND x."isDefault"))
              AS "accountId"
       FROM (SELECT DISTINCT "taskId" FROM ${cards}) c
       LEFT JOIN "cw_a" a ON a."taskId" = c."taskId")`;

/*
 * The ids of the cards of `cards` that are on the account bound at `account` (checked to be the
 * user's, as sql.ts SPAN_ACCOUNT), as one array column "ids". Each
 * tab reads them with this statement first and binds them into its second, which filters the base
 * tables with = ANY(ids): Postgres estimates a bound array by its length, where a CTE filtered on
 * the account reads as one row and turns every later join into a nested loop over whole CTEs.
 */
export const accountCards = (cards: string, account: string): string =>
  `SELECT coalesce(array_agg(c."taskId"), '{}') AS "ids"
     FROM (SELECT DISTINCT "taskId" FROM ${cards}) c
     JOIN "ca" ON "ca"."taskId" = c."taskId"
    WHERE "ca"."accountId" = (SELECT x."id" FROM "accounts" x
                               WHERE x."id" = ${account}::bigint AND x."userId" = $1)`;

/*
 * The workers of the cards `ids` names (a bound bigint[]): one row per card and agent whose session
 * moved it into inProgress, with the agent's name. A session with no agent is no worker.
 */
export const cardWorkers = (ids: string): string =>
  `SELECT DISTINCT e."taskId", ag."id" AS "agentId", ag."name"
     FROM "taskEvents" e
     JOIN "sessions" s ON s."id" = e."actorSessionId" AND s."userId" = $1
     JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
    WHERE e."userId" = $1 AND e."toStatus" = 'inProgress' AND e."taskId" = ANY (${ids})`;

// Whether a time falls in the range ($2, $3; $2 null for no start).
export const inRange = (expr: string): string =>
  `(($2::timestamptz IS NULL OR ${expr} >= $2::timestamptz) AND ${expr} < $3::timestamptz)`;

// Whether a time falls in the range before, bound at `from` and `to` (both null for `all`).
export const inBefore = (expr: string, from: string, to: string): string =>
  `(${from}::timestamptz IS NOT NULL AND ${expr} >= ${from}::timestamptz AND ${expr} < ${to}::timestamptz)`;

// A side panel's list is capped at this many entries; the answer counts the rest.
export const LIST_CAP = 200;

// The last four weeks (UsageCards.ts): the weekly window `weekStart` opens and the three before it,
// as five edges, oldest first, the last being `now`.
export const fourWeeks = (weekStart: Date, now: Date): Array<Date> => {
  const week = 7 * 24 * 3_600_000;
  return [3, 2, 1].map((n) => new Date(weekStart.getTime() - n * week)).concat([weekStart, now]);
};

// A timestamp read back from json_agg: Postgres writes it with an offset, the answer carries ISO.
export const iso = (value: string): string => new Date(value).toISOString();
