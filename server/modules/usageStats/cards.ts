import { heldCards, holds } from './attribution';
import { TOKENS } from './sql';

/*
 * SQL the Quality and Waiting tabs share (shared/validation/UsageCards.ts): which account a card
 * belongs to, what its workers spent on it, and who its workers are. Every piece binds $1 the user;
 * accountCards takes the placeholder the page's account is bound at (Quality's statement binds it at
 * $4, as sql.ts does, Waiting's at $2), and inRange reads the range at $2 and $3.
 */

/*
 * CTEs over the cards of `cards` (a CTE with a "taskId" column, the user's cards), yielding:
 *  - "cw"  each usage row a worker session wrote on one of those cards, by the rule the Tasks lens
 *          attributes rows with (attribution.ts heldCards): the card the session held in
 *          inProgress during the row's run. Columns id, taskId, sessionId, accountId, tokens. Every
 *          hold of the sessions is weighed, on whatever card, so a row is never given to two cards.
 *  - "ca"  each card's account: the one holding most of "cw"'s tokens on it (the lowest id on a
 *          tie), else the user's default account (null when the user has none).
 * Only the sessions that worked these cards are read, through the usage table's sessionId index.
 */
export const cardWork = (cards: string): string =>
  `"cw_s" AS (
     SELECT DISTINCT e."actorSessionId" AS "sessionId" FROM "taskEvents" e
      WHERE e."userId" = $1 AND e."toStatus" = 'inProgress' AND e."actorSessionId" IS NOT NULL
        AND e."taskId" IN (SELECT "taskId" FROM ${cards})),
   "cw_u" AS (
     SELECT u."id", u."sessionId", u."createdAt" FROM "usage" u
      WHERE u."sessionId" IN (SELECT "sessionId" FROM "cw_s")),
   ${heldCards('cw_h', '"cw_u"', '"cw_s"')},
   "cw" AS (
     SELECT u."id", h."taskId", u."sessionId", u."accountId", ${TOKENS} AS "tokens"
       FROM "cw_h" h
       JOIN "usage" u ON u."id" = h."id"
      WHERE h."taskId" IN (SELECT "taskId" FROM ${cards})),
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
 * The workers of the cards `ids` names (a bound bigint[]), as the CTE `name`: one row per card and
 * agent whose session held it (attribution.ts holds: accepted it from the queue, never a leader or
 * the owner moving it into inProgress), with the agent's name.
 */
export const cardWorkers = (name: string, ids: string): string =>
  `${holds(`${name}_h`, `SELECT unnest(${ids})`)},
   "${name}" AS (
     SELECT DISTINCT h."taskId", ag."id" AS "agentId", ag."name"
       FROM "${name}_h" h
       JOIN "agents" ag ON ag."id" = h."agentId" AND ag."userId" = $1
      WHERE h."take")`;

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
