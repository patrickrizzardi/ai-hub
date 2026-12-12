import { DEFAULT_VERIFY_FAIL_LIMIT } from '../../../shared/validation/Project';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { TaskStatus } from '../../../shared/validation/Board';
import type {
  QualityLens,
  QualityWorker,
  RecurringFinding,
  UsageQuality,
} from '../../../shared/validation/UsageCards';
import {
  LIST_CAP,
  accountCards,
  cardWork,
  cardWorkers,
  fourWeeks,
  inBefore,
  inRange,
  iso,
} from './cards';
import type { Bounds } from './range';
import { rangeOf } from './range';
import { RESULT_MS, TOKENS, count, finishedRun, spanBinds, spreadColumns, spreadOf } from './sql';
import type { SpreadColumns } from './sql';

/*
 * The Usage page's Quality tab (shared/validation/UsageCards.ts UsageQuality): how often each
 * worker's cards come back from review, what each verifier lens finds, and which findings recur
 * against which worker. Two statements: CANDIDATES finds the cards any part reads that are on the
 * account (cards.ts cardWork and accountCards), and QUALITY reads those cards, each part a GROUP BY
 * returned as JSON.
 *
 * Binds: $1 the user, $2 and $3 the range, $4 the account (sql.ts) in CANDIDATES and the cards it
 * found in QUALITY, $5 and $6 the range before (null for `all`). CANDIDATES binds $7 the start of
 * the recurring findings' history: the range's start or the last four weeks', whichever is earlier
 * (null for `all`). QUALITY binds $7 to $11 the edges of the last four weeks (cards.ts fourWeeks),
 * $12 the limit of a card with no project and $13 that start.
 */

const inPrevious = (expr: string): string => inBefore(expr, '$5', '$6');

// Whether a raise falls in the recurring findings' history, which starts at the bind `start`.
const inHistory = (expr: string, start: string): string =>
  `(${start}::timestamptz IS NULL OR ${expr} >= ${start}::timestamptz)`;
const FOUND = finishedRun('v');

const WEEKS = [0, 1, 2, 3]
  .map(
    (week) =>
      `count(*) FILTER (WHERE r."at" >= $${7 + week}::timestamptz AND r."at" < $${8 + week}::timestamptz)`,
  )
  .join(', ');

// The user's verifier runs whose card `cards` admits, and the findings they raised.
const reviews = (cards: string): string => `"ver" AS (
    SELECT v."id", v."taskId", v."round", v."agentId", v."lens", v."sessionId", v."verdict",
           v."findings", v."createdAt", v."decidedAt"
      FROM "tasks" t JOIN "taskVerifications" v ON v."taskId" = t."id" AND v."userId" = $1
     WHERE t."userId" = $1 AND ${cards}),
  "first" AS (SELECT "taskId", min("createdAt") AS "firstReview" FROM "ver" GROUP BY 1),
  "raised" AS (
    SELECT v."taskId", v."round", v."agentId" AS "reviewerId", v."decidedAt" AS "at", f."text"
      FROM "ver" v CROSS JOIN LATERAL unnest(v."findings") AS f("text")
     WHERE ${FOUND} AND v."decidedAt" IS NOT NULL),
  "hot" AS (SELECT DISTINCT "reviewerId", "text" FROM "raised" WHERE ${inRange('"at"')})`;

/*
 * The cards any part reads: those first reviewed in the range or the range before, those with a
 * verifier run started in the range, and every card a finding raised in the range was raised on by
 * the same reviewer within the recurring findings' history (UsageCards.ts RecurringFinding), on the
 * account.
 */
const CANDIDATES = `WITH
  ${reviews('true')},
  "candidates" AS (
    SELECT "taskId" FROM "first" WHERE ${inRange('"firstReview"')} OR ${inPrevious('"firstReview"')}
    UNION SELECT "taskId" FROM "ver" WHERE ${inRange('"createdAt"')}
    UNION SELECT r."taskId" FROM "raised" r JOIN "hot" USING ("reviewerId", "text")
           WHERE ${inHistory('r."at"', '$7')}),
  ${cardWork('"candidates"')}
${accountCards('"candidates"', '$4')}`;

const QUALITY = `WITH
  ${reviews('t."id" = ANY ($4::bigint[])')},
  ${cardWorkers('workers', '$4::bigint[]')},
  "rounds" AS (
    SELECT v."taskId", v."round", bool_and(v."verdict" = 'pass') AS "passed",
           max(v."decidedAt") AS "settled",
           coalesce(sum(cardinality(v."findings")) FILTER (WHERE ${FOUND}), 0) AS "findings"
      FROM "ver" v
     GROUP BY 1, 2),
  "card" AS (
    SELECT t."id" AS "taskId", t."title", t."status", bp."title" AS "plan",
           t."failedVerifications" AS "failed", CASE WHEN t."projectId" IS NULL THEN $12::int ELSE pr."verifyFailLimit" END AS "failLimit",
           t."status" = 'done' AS "done",
           (t."status" = 'blocked' AND t."blockedBy" = 'patrick') AS "waitsOnOwner",
           count(r."round") AS "rounds", sum(r."findings") AS "findings",
           CASE WHEN t."status" = 'done' THEN
             extract(epoch FROM min(r."settled") FILTER (WHERE r."passed") - f."firstReview")::float8
           END AS "toPass",
           CASE WHEN ${inRange('f."firstReview"')} THEN 'now'
                WHEN ${inPrevious('f."firstReview"')} THEN 'before' END AS "span"
      FROM "tasks" t
      JOIN "first" f ON f."taskId" = t."id"
      JOIN "rounds" r ON r."taskId" = t."id"
      LEFT JOIN "boardPlans" bp ON bp."id" = t."planId" AND bp."userId" = $1
      LEFT JOIN "projects" pr ON pr."id" = t."projectId" AND pr."userId" = $1
     WHERE t."userId" = $1 AND t."id" = ANY ($4::bigint[])
     GROUP BY t."id", t."projectId", bp."title", f."firstReview", pr."verifyFailLimit"),
  "tiles" AS (
    SELECT "span", count(*) FILTER (WHERE "done") AS "done",
           count(*) FILTER (WHERE "done" AND "failed" = 0) AS "firstPass",
           avg("rounds")::float8 AS "rounds", avg("findings")::float8 AS "findings",
           percentile_disc(0.5) WITHIN GROUP (ORDER BY "toPass") AS "toPass"
      FROM "card" WHERE "span" IS NOT NULL GROUP BY 1),
  "current" AS (SELECT "taskId" FROM "card" WHERE "span" = 'now'),
  ${cardWork('"current"')},
  "spent" AS (
    SELECT w."taskId", s."agentId", sum(w."tokens") AS "tokens"
      FROM "cw" w JOIN "sessions" s ON s."id" = w."sessionId" GROUP BY 1, 2),
  "worked" AS (
    SELECT c.*, k."agentId", k."name", coalesce(sp."tokens", 0)::float8 AS "workerTokens",
           row_number() OVER (PARTITION BY k."agentId"
                              ORDER BY c."rounds" DESC, c."findings" DESC, c."taskId" DESC) AS "rank"
      FROM "card" c
      JOIN "workers" k ON k."taskId" = c."taskId"
      LEFT JOIN "spent" sp ON sp."taskId" = c."taskId" AND sp."agentId" = k."agentId"
     WHERE c."span" = 'now'),
  "workerRows" AS (
    SELECT x."agentId", max(x."name") AS "name", count(*) AS "tasks",
           count(*) FILTER (WHERE x."done") AS "done",
           count(*) FILTER (WHERE x."done" AND x."failed" = 0) AS "firstPass",
           count(*) FILTER (WHERE x."done" AND x."failed" <= 1) AS "byRound2",
           count(*) FILTER (WHERE x."waitsOnOwner" AND x."failed" >= x."failLimit") AS "needsOwner",
           ${spreadColumns('x."rounds"', 'rounds')},
           sum(x."findings") AS "findings", ${spreadColumns('x."findings"', 'perTask')},
           ${spreadColumns('x."toPass"', 'toPass', 'x."toPass" IS NOT NULL')},
           sum(x."workerTokens") AS "workerTokens", ${spreadColumns('x."workerTokens"', 'tokens')},
           coalesce(json_agg(json_build_object(
             'id', x."taskId", 'title', x."title", 'plan', x."plan", 'rounds', x."rounds",
             'findings', x."findings", 'status', x."status", 'waitsOnOwner', x."waitsOnOwner")
             ORDER BY x."rank") FILTER (WHERE x."rank" <= ${LIST_CAP}), '[]') AS "cards"
      FROM "worked" x GROUP BY x."agentId"),
  "vy" AS (SELECT v.* FROM "ver" v WHERE ${inRange('v."createdAt"')}),
  "vu" AS (
    SELECT x."sessionId", sum(x."tokens") AS "tokens", sum(x."ms") AS "ms"
      FROM (SELECT u."sessionId", ${TOKENS} AS "tokens", ${RESULT_MS} AS "ms" FROM "usage" u
             WHERE u."sessionId" IN (SELECT "sessionId" FROM "vy")) x
     GROUP BY 1),
  "lensRounds" AS (
    SELECT y."lens", avg(y."rounds")::float8 AS "rounds" FROM (
      SELECT v."lens", v."taskId",
             count(DISTINCT v."round") FILTER (WHERE v."round" <= coalesce(p."passRound", v."round"))
               AS "rounds"
        FROM "vy" v
        LEFT JOIN (SELECT "lens", "taskId", min("round") AS "passRound" FROM "vy"
                    WHERE "verdict" = 'pass' GROUP BY 1, 2) p
          ON p."lens" = v."lens" AND p."taskId" = v."taskId"
       GROUP BY 1, 2) y
     GROUP BY 1),
  "lensText" AS (
    SELECT v."lens", f."text", count(*) AS "times",
           row_number() OVER (PARTITION BY v."lens" ORDER BY count(*) DESC, f."text") AS "rank"
      FROM "vy" v CROSS JOIN LATERAL unnest(v."findings") AS f("text")
     WHERE ${FOUND} GROUP BY 1, 2),
  "lensRows" AS (
    SELECT v."lens", count(*) AS "runs", count(*) FILTER (WHERE ${FOUND}) AS "finished",
           coalesce(sum(cardinality(v."findings")) FILTER (WHERE ${FOUND}), 0) AS "findings",
           count(*) FILTER (WHERE ${FOUND} AND cardinality(v."findings") > 0) AS "foundAny",
           coalesce(sum(cardinality(v."findings")) FILTER (WHERE ${FOUND} AND v."round" = 1), 0)
             AS "inRound1",
           coalesce(sum(vu."tokens"), 0) AS "tokens", coalesce(sum(vu."ms"), 0) AS "ms",
           coalesce(array_agg(DISTINCT ag."name") FILTER (WHERE ag."name" IS NOT NULL), '{}')
             AS "agents",
           max(lr."rounds") AS "rounds",
           (SELECT coalesce(json_agg(json_build_object('text', t."text", 'times', t."times")
                                     ORDER BY t."rank") FILTER (WHERE t."rank" <= ${LIST_CAP}), '[]')
              FROM "lensText" t WHERE t."lens" = v."lens") AS "common",
           (SELECT count(*) FROM "lensText" t WHERE t."lens" = v."lens") AS "texts"
      FROM "vy" v
      LEFT JOIN "vu" ON vu."sessionId" = v."sessionId"
      LEFT JOIN "agents" ag ON ag."id" = v."agentId" AND ag."userId" = $1
      LEFT JOIN "lensRounds" lr ON lr."lens" = v."lens"
     GROUP BY v."lens"),
  "against" AS (
    SELECT r.*, k."agentId" AS "workerId", k."name" AS "workerName"
      FROM "raised" r
      JOIN "hot" USING ("reviewerId", "text")
      JOIN "workers" k ON k."taskId" = r."taskId"
     WHERE ${inHistory('r."at"', '$13')}),
  "recurring" AS (
    SELECT r."text", r."reviewerId", r."workerId", max(r."workerName") AS "workerName",
           count(*) FILTER (WHERE ${inRange('r."at"')}) AS "times",
           count(DISTINCT r."taskId") FILTER (WHERE ${inRange('r."at"')}) AS "tasks",
           min(r."at") FILTER (WHERE ${inRange('r."at"')}) AS "firstAt",
           max(r."at") FILTER (WHERE ${inRange('r."at"')}) AS "lastAt",
           json_build_array(${WEEKS}) AS "perWeek",
           min(r."at") AS "firstEver", count(*) AS "ever"
      FROM "against" r
     GROUP BY 1, 2, 3
    HAVING count(*) FILTER (WHERE ${inRange('r."at"')}) >= 2),
  "definitions" AS (
    SELECT lc."targetId", lc."decidedAt", lc."reason", lc."id"
      FROM "libraryChanges" lc
     WHERE lc."userId" = $1 AND lc."kind" = 'agent' AND lc."operation" = 'update'
       AND lc."status" = 'approved' AND lc."decidedAt" IS NOT NULL
       AND 'definition' = ANY (lc."changedFields")),
  "raisedAt" AS (
    SELECT r."text", r."reviewerId", r."workerId",
           json_agg(json_build_object('id', r."taskId", 'title', t."title", 'round', r."round",
                                      'at', r."at") ORDER BY r."rank") AS "raised"
      FROM (SELECT a.*, row_number() OVER (PARTITION BY a."text", a."reviewerId", a."workerId"
                                           ORDER BY a."at" DESC, a."taskId" DESC, a."round" DESC)
                          AS "rank"
              FROM "against" a
              JOIN "recurring" g USING ("text", "reviewerId", "workerId")) r
      JOIN "tasks" t ON t."id" = r."taskId"
     WHERE r."rank" <= ${LIST_CAP}
     GROUP BY 1, 2, 3)
SELECT
  (SELECT coalesce(json_agg(t), '[]') FROM "tiles" t) AS "tiles",
  (SELECT coalesce(json_agg(w), '[]') FROM "workerRows" w) AS "workers",
  (SELECT coalesce(json_agg(l), '[]') FROM "lensRows" l) AS "lenses",
  (SELECT coalesce(json_agg(json_build_object(
            'text', g."text", 'reviewerId', g."reviewerId", 'reviewerName', ag."name",
            'workerId', g."workerId", 'workerName', g."workerName", 'times', g."times",
            'tasks', g."tasks", 'firstAt', g."firstAt", 'lastAt', g."lastAt",
            'perWeek', g."perWeek", 'ever', g."ever", 'raised', ra."raised",
            'definition', (SELECT json_build_object('at', d."decidedAt", 'reason', d."reason")
                             FROM "definitions" d
                            WHERE d."targetId" = g."workerId" AND d."decidedAt" >= g."firstEver"
                            ORDER BY d."decidedAt" DESC, d."id" DESC LIMIT 1))), '[]')
     FROM "recurring" g
     JOIN "agents" ag ON ag."id" = g."reviewerId" AND ag."userId" = $1
     JOIN "raisedAt" ra USING ("text", "reviewerId", "workerId")) AS "recurring"`;

// JSON numbers of bigint and numeric arrive as numbers; avg and percentiles may be null.
type Num = number | null;

interface TileJson {
  span: 'now' | 'before';
  done: number;
  firstPass: number;
  rounds: Num;
  findings: Num;
  toPass: Num;
}

type WorkerJson = SpreadColumns<'rounds'> &
  SpreadColumns<'perTask'> &
  SpreadColumns<'toPass'> &
  SpreadColumns<'tokens'> & {
    agentId: number;
    name: string;
    tasks: number;
    done: number;
    firstPass: number;
    byRound2: number;
    needsOwner: number;
    findings: number;
    workerTokens: number;
    cards: Array<{
      id: number;
      title: string;
      plan: string | null;
      rounds: number;
      findings: number;
      status: TaskStatus;
      waitsOnOwner: boolean;
    }>;
  };

interface LensJson {
  lens: string;
  runs: number;
  finished: number;
  findings: number;
  foundAny: number;
  inRound1: number;
  tokens: number;
  ms: number;
  agents: Array<string>;
  rounds: Num;
  common: Array<{ text: string; times: number }>;
  texts: number;
}

interface RecurringJson {
  text: string;
  reviewerId: number;
  reviewerName: string;
  workerId: number;
  workerName: string;
  times: number;
  tasks: number;
  firstAt: string;
  lastAt: string;
  perWeek: Array<number>;
  ever: number;
  raised: Array<{ id: number; title: string; round: number; at: string }>;
  definition: { at: string; reason: string } | null;
}

interface QualitySql {
  tiles: Array<TileJson>;
  workers: Array<WorkerJson>;
  lenses: Array<LensJson>;
  recurring: Array<RecurringJson>;
}

const rate = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

const workerOf = (row: WorkerJson): QualityWorker => ({
  key: String(row.agentId),
  name: row.name,
  tasks: row.tasks,
  done: row.done,
  firstPass: rate(row.firstPass, row.done),
  byRound2: rate(row.byRound2, row.done),
  needsOwner: row.needsOwner,
  rounds: spreadOf(row, 'rounds'),
  findings: { total: count(row.findings), perTask: spreadOf(row, 'perTask') },
  toPassSecs: spreadOf(row, 'toPass'),
  workerTokens: { total: count(row.workerTokens), perTask: spreadOf(row, 'tokens') },
  cards: row.cards,
  moreCards: row.tasks - row.cards.length,
});

const lensOf = (row: LensJson): QualityLens => ({
  lens: row.lens,
  agents: row.agents.toSorted((a, b) => a.localeCompare(b)),
  runs: row.runs,
  finished: row.finished,
  findings: row.findings,
  perRun: rate(row.findings, row.finished),
  foundAny: rate(row.foundAny, row.finished),
  rounds: row.rounds,
  inRound1: rate(row.inRound1, row.findings),
  tokens: row.tokens,
  secs: row.ms / 1000,
  tokensPerFinding: rate(row.tokens, row.findings),
  findingsPerMTokens: rate(row.findings, row.tokens / 1_000_000),
  common: row.common,
  moreCommon: row.texts - row.common.length,
});

const recurringOf = (row: RecurringJson): RecurringFinding => {
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0] = row.perWeek;
  return {
    text: row.text,
    reviewer: { id: row.reviewerId, name: row.reviewerName },
    worker: { id: row.workerId, name: row.workerName },
    times: row.times,
    tasks: row.tasks,
    firstAt: iso(row.firstAt),
    lastAt: iso(row.lastAt),
    perWeek: [w0, w1, w2, w3],
    change: w2 + w3 - (w0 + w1),
    definitionChange:
      row.definition === null
        ? null
        : { at: iso(row.definition.at), reason: row.definition.reason },
    raised: row.raised.map((entry) => ({
      task: { id: entry.id, title: entry.title },
      round: entry.round,
      at: iso(entry.at),
    })),
    moreRaised: row.ever - row.raised.length,
  };
};

/** The Quality tab over the range, at `now` (the newest of the last four weeks runs to it). */
export const usageQuality = async (
  userId: number,
  bounds: Bounds,
  now: Date,
): Promise<UsageQuality> => {
  const [user, from, to, account] = spanBinds(userId, bounds);
  const weeks = fourWeeks(bounds.weekStart, now);
  const history =
    bounds.from === null
      ? null
      : new Date(Math.min(bounds.from.getTime(), (weeks[0] ?? now).getTime())).toISOString();
  const previousSpan = [
    bounds.previous?.from.toISOString() ?? null,
    bounds.previous?.to.toISOString() ?? null,
  ];
  const [found] = await sequelize.query<{ ids: Array<string> }>(CANDIDATES, {
    bind: [user, from, to, account, ...previousSpan, history],
    type: QueryTypes.SELECT,
  });
  const [answer] = await sequelize.query<QualitySql>(QUALITY, {
    bind: [
      user,
      from,
      to,
      found?.ids ?? [],
      ...previousSpan,
      ...weeks.map((edge) => edge.toISOString()),
      DEFAULT_VERIFY_FAIL_LIMIT,
      history,
    ],
    type: QueryTypes.SELECT,
  });
  if (answer === undefined) throw new Error('The Quality query returned no row');
  const tileOf = (span: TileJson['span']): TileJson | undefined =>
    answer.tiles.find((tile) => tile.span === span);
  const current = tileOf('now');
  const before = bounds.previous === null ? null : tileOf('before');
  const tile = (read: (t: TileJson) => Num): UsageQuality['tiles']['firstPass'] => ({
    value: current === undefined ? null : read(current),
    previous: before === null || before === undefined ? null : read(before),
  });
  return {
    range: rangeOf(bounds),
    tiles: {
      firstPass: tile((t) => rate(t.firstPass, t.done)),
      done: {
        value: current?.done ?? 0,
        previous: bounds.previous === null ? null : (before?.done ?? 0),
      },
      roundsPerTask: tile((t) => t.rounds),
      findingsPerTask: tile((t) => t.findings),
      reviewToPassSecs: tile((t) => t.toPass),
    },
    workers: answer.workers
      .map(workerOf)
      .sort((a, b) => b.tasks - a.tasks || a.name.localeCompare(b.name)),
    reviewers: answer.lenses
      .map(lensOf)
      .sort((a, b) => b.findings - a.findings || a.lens.localeCompare(b.lens)),
    recurring: answer.recurring
      .map(recurringOf)
      .sort(
        (a, b) =>
          b.times - a.times ||
          a.text.localeCompare(b.text) ||
          a.reviewer.id - b.reviewer.id ||
          a.worker.id - b.worker.id,
      ),
  };
};
