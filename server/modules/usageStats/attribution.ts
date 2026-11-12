import type { UsagePlace } from '../../../shared/validation/UsageTabs';
import type { ChatUsageRow, UsageTotals } from '../../../shared/validation/UsageStats';
import { IN_SPAN, RESULT_MS, TOKENS, count, spreadColumns, spreadOf } from './sql';
import type { SpreadColumns } from './sql';

// Every lens row carries the same spread.
type RunSpread = NonNullable<ChatUsageRow['spread']>;

// cspell:words FMDD

/*
 * The card a worker's usage row goes to, the one rule the Tasks and Plans lenses (ATTRIBUTED), the
 * card-to-account rule and Quality's worker tokens (cards.ts cardWork) all read. Binds $1 the user.
 *
 * A usage row is written when its turn's result arrives, after the turn's work, and a worker moves
 * its card out of inProgress (to review, blocked, done) inside that turn, so the row's own instant
 * often lies after the card left. The row is therefore read over its run: the session's run whose
 * start and end (or open end) hold the row's createdAt, the latest to start on an overlap, and the
 * row's work spans that run's start to the row. A row's card is the card the session held in
 * inProgress at some point of that span: the session moved it into inProgress (taskEvents) at or
 * before the row, and the card's next event came after the run started. A row no run holds (one from
 * before the runs table, or of a run whose row was never written) has a span of its own instant
 * alone, [moved in, next event). When the span meets several such intervals, on one card or on
 * several, the latest to start wins, so a run that takes a second card gives the rows written after
 * it took it to the second, and every row goes to one card or to none.
 *
 * `name` names the CTE this yields (columns "id" the usage row, "taskId" its card; only rows of a
 * card), with helpers named after it; `rows` is a CTE or subquery of usage rows ("id", "sessionId",
 * "createdAt"), and `sessions` one of the sessions whose rows are weighed ("sessionId"). Every
 * inProgress interval of those sessions is weighed, on whatever card, so a row is never given to two.
 */
export const heldCards = (name: string, rows: string, sessions: string): string =>
  `"${name}_m" AS (
     SELECT m."taskId", m."actorSessionId", m."at", m."id", m."until" FROM (
       SELECT e."taskId", e."actorSessionId", e."toStatus", e."at", e."id",
              lead(e."at") OVER (PARTITION BY e."taskId" ORDER BY e."at", e."id") AS "until"
         FROM "taskEvents" e
        WHERE e."userId" = $1
          AND e."taskId" IN (
            SELECT x."taskId" FROM "taskEvents" x
              JOIN ${sessions} s ON s."sessionId" = x."actorSessionId"
             WHERE x."userId" = $1 AND x."toStatus" = 'inProgress')) m
      WHERE m."toStatus" = 'inProgress'
        AND m."actorSessionId" IN (SELECT "sessionId" FROM ${sessions})),
   "${name}_r" AS (
     SELECT u."id", u."sessionId", u."createdAt", coalesce(r."startedAt", u."createdAt") AS "from"
       FROM ${rows} u
       LEFT JOIN LATERAL (
         SELECT x."startedAt" FROM "runs" x
          WHERE x."sessionId" = u."sessionId" AND x."userId" = $1
            AND x."startedAt" <= u."createdAt"
            AND (x."endedAt" IS NULL OR u."createdAt" <= x."endedAt")
          ORDER BY x."startedAt" DESC, x."id" DESC LIMIT 1) r ON true
      WHERE u."sessionId" IN (SELECT "actorSessionId" FROM "${name}_m")),
   "${name}" AS (
     SELECT DISTINCT ON (u."id") u."id", m."taskId"
       FROM "${name}_r" u
       JOIN "${name}_m" m ON m."actorSessionId" = u."sessionId" AND m."at" <= u."createdAt"
        AND (m."until" IS NULL OR m."until" > u."from")
      ORDER BY u."id", m."at" DESC, m."id" DESC)`;

/*
 * Where each usage row of the range belongs, for the Chats, Tasks and Plans lenses: one row of the
 * CTE "a" per usage row in the span, never more, so every lens's column and its outside total add
 * up to the summary's Tokens tile exactly. Binds $1 the user, $2 and $3 the span and $4 the account
 * (sql.ts); a query's own binds start at $5.
 *
 * "a" carries, for each usage row (u."id"):
 *  - sessionId, agentId, tokens, ms, cost, createdAt; ms is the result's wall time on its lead row
 *    and 0 on its other model rows (sql.ts RESULT_MS)
 *  - chatId      the root of the session's dispatch tree (the parentSessionId chain); null when that
 *                root is a verifier session, which the Sessions list leaves out (sessions.ts
 *                findAllSessions) and so is no chat
 *  - taskId      a verifier session's card (taskVerifications.sessionId), whole; otherwise the card
 *                the session held in inProgress during the row's run (heldCards above). Null for a
 *                row of no card.
 *  - planId      the card's plan; for a row of no plan's card, the plan of the nearest planning
 *                session (planSessions.sessionId) at or above the session in its tree
 *  - planningId  that planning session, when the plan came from it rather than from a card
 *  - planTaskId  taskId when the card belongs to a plan, else null
 */
export const ATTRIBUTED = `RECURSIVE
  "u" AS (
    SELECT u."id", u."sessionId", u."createdAt", ${TOKENS} AS "tokens", ${RESULT_MS} AS "ms",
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
  ${heldCards('worked', '"u"', '"ran"')},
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
 * The per-run spread of a lens's rows, as the body of a CTE over "a": one row per value of `key`,
 * a run being a session's rows of that key, with spreadColumns' columns for its tokens ("tokens…")
 * and its wall time in ms ("ms…"). Join it on "key".
 */
export const runSpread = (key: string): string =>
  `SELECT x."key", ${spreadColumns('x."tokens"', 'tokens')}, ${spreadColumns('x."ms"', 'ms')}
     FROM (SELECT ${key} AS "key", a."sessionId", sum(a."tokens") AS "tokens", sum(a."ms") AS "ms"
             FROM "a" GROUP BY 1, a."sessionId") x
    GROUP BY x."key"`;

export type RunSpreadColumns = SpreadColumns<'tokens'> & SpreadColumns<'ms'>;

/** A row's spread from runSpread's columns. Every row has at least one run, so both are set. */
export const rowSpread = (row: RunSpreadColumns): RunSpread => {
  const tokens = spreadOf(row, 'tokens');
  const secs = spreadOf(row, 'ms', 1000);
  if (tokens === null || secs === null) throw new Error('A usage row has no run to spread over');
  return { tokens, secs };
};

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

/*
 * Where the sessions of a CTE `page` (with a "sessionId" column) ran, for a side panel's list
 * (UsageTabs.ts UsagePlace): the CTEs "up" and "root" for a WITH RECURSIVE, walking each session's
 * parentSessionId chain to its chat, through the user's ($1) sessions only. Join "root" on "start"
 * = the session, and cardOf it for its card; placeOf reads the columns PLACE_COLUMNS selects.
 */
export const placeWith = (page: string): string =>
  `"up" AS (
     SELECT p."sessionId" AS "start", s."id", s."parentSessionId", s."title", 0 AS "depth"
       FROM (SELECT DISTINCT "sessionId" FROM ${page}) p JOIN "sessions" s ON s."id" = p."sessionId"
     UNION ALL
     SELECT "up"."start", s."id", s."parentSessionId", s."title", "up"."depth" + 1
       FROM "up" JOIN "sessions" s ON s."id" = "up"."parentSessionId" AND s."userId" = $1
      WHERE "up"."depth" < 64),
   "root" AS (
     SELECT DISTINCT ON ("start") "start", "id", "title" FROM "up" ORDER BY "start", "depth" DESC)`;

export const PLACE_COLUMNS = `"root"."id" AS "chatId", "root"."title" AS "chatTitle",
       t."id" AS "taskId", t."title" AS "taskTitle", tv."round"`;

export interface PlaceColumns {
  sessionId: string;
  chatId: string;
  chatTitle: string | null;
  taskId: string | null;
  taskTitle: string | null;
  round: number | null;
}

export const placeOf = (row: PlaceColumns): UsagePlace => ({
  sessionId: row.sessionId,
  task:
    row.taskId === null || row.taskTitle === null
      ? null
      : { id: Number(row.taskId), title: row.taskTitle },
  round: row.round,
  chat: { sessionId: row.chatId, title: row.chatTitle },
});

// Whether the session has a run open now.
export const liveOf = (sessionExpr: string): string =>
  `EXISTS (SELECT 1 FROM "runs" x WHERE x."sessionId" = ${sessionExpr} AND x."endedAt" IS NULL)`;
