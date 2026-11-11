import type { UsageTotals } from '../../../shared/validation/UsageStats';
import { IN_SPAN, TOKENS, count } from './sql';

// cspell:words FMDD

/*
 * Where each usage row of the range belongs, for the Chats, Tasks and Plans lenses: one row of the
 * CTE "a" per usage row in the span, never more, so every lens's column and its outside total add
 * up to the summary's Tokens tile exactly. Binds $1 the user, $2 and $3 the span and $4 the account
 * (sql.ts); a query's own binds start at $5.
 *
 * "a" carries, for each usage row (u."id"):
 *  - sessionId, agentId, tokens, ms, cost, createdAt
 *  - chatId      the root of the session's dispatch tree (the parentSessionId chain); null when that
 *                root is a verifier session, which the Sessions list leaves out (sessions.ts
 *                findAllSessions) and so is no chat
 *  - taskId      a verifier session's card (taskVerifications.sessionId), whole; otherwise the card
 *                whose inProgress interval holds the row: the session moved that card into
 *                inProgress (taskEvents) at or before the row's createdAt, and the card's next event
 *                came after it. Half open, [moved in, next event). When a session's intervals
 *                overlap, the latest one to start wins. Null for a row of no card.
 *  - planId      the card's plan; for a row of no plan's card, the plan of the nearest planning
 *                session (planSessions.sessionId) at or above the session in its tree
 *  - planningId  that planning session, when the plan came from it rather than from a card
 *  - planTaskId  taskId when the card belongs to a plan, else null
 */
export const ATTRIBUTED = `RECURSIVE
  "u" AS (
    SELECT u."id", u."sessionId", u."createdAt", ${TOKENS} AS "tokens", u."durationMs" AS "ms",
           u."costMicros" AS "cost"
      FROM "usage" u
     WHERE ${IN_SPAN}),
  "ran" AS (SELECT DISTINCT "sessionId" FROM "u"),
  "up" AS (
    SELECT r."sessionId" AS "start", s."id", s."parentSessionId", 0 AS "depth"
      FROM "ran" r JOIN "sessions" s ON s."id" = r."sessionId"
    UNION ALL
    SELECT "up"."start", s."id", s."parentSessionId", "up"."depth" + 1
      FROM "up" JOIN "sessions" s ON s."id" = "up"."parentSessionId"
     WHERE "up"."depth" < 64),
  "root" AS (
    SELECT DISTINCT ON ("start") "start", "id" FROM "up" ORDER BY "start", "depth" DESC),
  "planned" AS (
    SELECT DISTINCT ON ("up"."start") "up"."start", ps."planId", ps."sessionId"
      FROM "up" JOIN "planSessions" ps ON ps."sessionId" = "up"."id"
     WHERE ps."userId" = $1 AND ps."planId" IS NOT NULL
     ORDER BY "up"."start", "up"."depth", ps."id" DESC),
  "moves" AS (
    SELECT e."taskId", e."actorSessionId", e."toStatus", e."at",
           lead(e."at") OVER (PARTITION BY e."taskId" ORDER BY e."at", e."id") AS "until"
      FROM "taskEvents" e
     WHERE e."userId" = $1
       AND e."taskId" IN (
         SELECT x."taskId" FROM "taskEvents" x JOIN "ran" r ON r."sessionId" = x."actorSessionId"
          WHERE x."userId" = $1 AND x."toStatus" = 'inProgress')),
  "worked" AS (
    SELECT DISTINCT ON (u."id") u."id", m."taskId"
      FROM "u"
      JOIN "moves" m ON m."actorSessionId" = u."sessionId" AND m."toStatus" = 'inProgress'
       AND u."createdAt" >= m."at" AND (m."until" IS NULL OR u."createdAt" < m."until")
     ORDER BY u."id", m."at" DESC),
  "a" AS (
    SELECT u."id", u."sessionId", u."createdAt", u."tokens", u."ms", u."cost", s."agentId",
           CASE WHEN rv."sessionId" IS NULL THEN "root"."id" END AS "chatId",
           t."id" AS "taskId",
           coalesce(t."planId", p."planId") AS "planId",
           CASE WHEN t."planId" IS NULL THEN p."sessionId" END AS "planningId",
           CASE WHEN t."planId" IS NOT NULL THEN t."id" END AS "planTaskId"
      FROM "u"
      JOIN "sessions" s ON s."id" = u."sessionId"
      JOIN "root" ON "root"."start" = u."sessionId"
      LEFT JOIN "taskVerifications" rv ON rv."sessionId" = "root"."id" AND rv."userId" = $1
      LEFT JOIN "taskVerifications" v ON v."sessionId" = u."sessionId" AND v."userId" = $1
      LEFT JOIN "worked" w ON w."id" = u."id"
      LEFT JOIN "tasks" t ON t."id" = coalesce(v."taskId", w."taskId") AND t."userId" = $1
      LEFT JOIN "planned" p ON p."start" = u."sessionId")`;

/*
 * The figures of a group of "a": runs (distinct sessions), tokens, ms and cost. Runs do not add up
 * across groups (a session split between two cards is a run of each); the other three do.
 */
export const FIGURES = `count(DISTINCT a."sessionId") AS "runs", coalesce(sum(a."tokens"), 0) AS "tokens",
       coalesce(sum(a."ms"), 0) AS "ms", coalesce(sum(a."cost"), 0) AS "cost"`;

// FIGURES as Postgres returns them (counts and sums of bigint come back as text), and as an answer
// carries them.
export interface FigureColumns {
  runs: string;
  tokens: string;
  ms: string;
  cost: string;
}

export const totalsOf = (row: FigureColumns): UsageTotals => ({
  runs: count(row.runs),
  tokens: count(row.tokens),
  secs: count(row.ms) / 1000,
  costMicros: count(row.cost),
});

export const NONE: UsageTotals = { runs: 0, tokens: 0, secs: 0, costMicros: 0 };

/*
 * A chat's name: its title, or for an untitled chat "Chat with <agent>, <day> <month>" from its
 * agent and the day it started in the caller's time zone, "Chat, <day> <month>" with no agent. `s`
 * is the session, `ag` its agent (LEFT JOIN), and `tzBind` the placeholder the zone is bound to.
 */
export const chatName = (tzBind: string): string =>
  `coalesce(nullif(btrim(s."title"), ''),
     'Chat' || coalesce(' with ' || ag."name", '') || ', '
       || to_char(s."createdAt" AT TIME ZONE ${tzBind}::text, 'FMDD Mon'))`;

/*
 * The card a session worked on: the one it verified, else the newest it moved into inProgress.
 * `sessionExpr` names the session id; binds $1 the user. Yields "taskId" and "taskTitle".
 */
export const cardOf = (sessionExpr: string): string =>
  `LEFT JOIN "taskVerifications" tv ON tv."sessionId" = ${sessionExpr} AND tv."userId" = $1
   LEFT JOIN LATERAL (
     SELECT e."taskId" FROM "taskEvents" e
      WHERE e."actorSessionId" = ${sessionExpr} AND e."toStatus" = 'inProgress'
        AND e."userId" = $1
      ORDER BY e."at" DESC, e."id" DESC LIMIT 1) w ON true
   LEFT JOIN "tasks" t ON t."id" = coalesce(tv."taskId", w."taskId") AND t."userId" = $1`;

// Whether the session has a run open now.
export const liveOf = (sessionExpr: string): string =>
  `EXISTS (SELECT 1 FROM "runs" x WHERE x."sessionId" = ${sessionExpr} AND x."endedAt" IS NULL)`;
