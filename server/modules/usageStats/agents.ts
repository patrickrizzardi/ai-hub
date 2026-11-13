import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import { LibraryError } from '../library/errors';
import type {
  AgentUsageDetail,
  AgentUsageRow,
  AgentUsageRows,
  AgentUsageRun,
  ReviewerFigures,
  UsageTotals,
} from '../../../shared/validation/UsageStats';
import { cardOf, liveOf, rowSpread, tookBy } from './attribution';
import type { RunSpreadColumns } from './attribution';
import type { Bounds } from './range';
import { DAY, HOUR, rangeOf } from './range';
import { IN_SPAN, RESULT_MS, TOKENS, count, finishedRun, spanBinds, spreadColumns } from './sql';

/*
 * The Agents lens of the Usage page and one agent's detail (shared/validation/UsageStats.ts). A run
 * is a session with usage in the range, and it belongs to the agent in sessions.agentId; sessions
 * with no agent make the lens's noAgent figures. Every figure is a GROUP BY over the account's usage
 * rows, one query per kind of figure, whatever the number of agents.
 */

type Breakdown = AgentUsageDetail['breakdown'];

interface FigureRow {
  agentId: string | null;
  name: string | null;
  model: AgentUsageRow['model'] | null;
  effort: AgentUsageRow['effort'] | null;
  runs: string;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  thinking: string;
  ms: string;
  cost: string;
}

interface Lens {
  answer: AgentUsageRows;
  breakdowns: Map<number, Breakdown>;
}

const figures = async (userId: number, bounds: Bounds): Promise<Array<FigureRow>> =>
  sequelize.query<FigureRow>(
    `SELECT s."agentId", a."name", a."defaultModel" AS "model", a."defaultEffort" AS "effort",
            count(DISTINCT u."sessionId") AS "runs",
            sum(u."inputTokens") AS "input", sum(u."outputTokens") AS "output",
            sum(u."cacheReadTokens") AS "cacheRead", sum(u."cacheCreationTokens") AS "cacheWrite",
            sum(u."thinkingTokens") AS "thinking",
            sum(u."ms") AS "ms", sum(u."costMicros") AS "cost"
       FROM (SELECT u.*, ${RESULT_MS} AS "ms" FROM "usage" u WHERE ${IN_SPAN}) u
       JOIN "sessions" s ON s."id" = u."sessionId"
       LEFT JOIN "agents" a ON a."id" = s."agentId" AND a."userId" = $1
      GROUP BY s."agentId", a."id"`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );

// Each agent's spread of tokens and wall time per run (a session's usage in the range).
const spreads = async (
  userId: number,
  bounds: Bounds,
): Promise<Map<number, NonNullable<AgentUsageRow['spread']>>> => {
  const rows = await sequelize.query<RunSpreadColumns & { agentId: string }>(
    `SELECT x."agentId", ${spreadColumns('x."tokens"', 'tokens')}, ${spreadColumns('x."ms"', 'ms')}
       FROM (SELECT s."agentId", u."sessionId", sum(u."tokens") AS "tokens", sum(u."ms") AS "ms"
               FROM (SELECT u."sessionId", ${TOKENS} AS "tokens", ${RESULT_MS} AS "ms"
                       FROM "usage" u WHERE ${IN_SPAN}) u
               JOIN "sessions" s ON s."id" = u."sessionId"
              WHERE s."agentId" IS NOT NULL
              GROUP BY s."agentId", u."sessionId") x
      GROUP BY x."agentId"`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [Number(row.agentId), rowSpread(row)]));
};

// Runs per agent per bucket, each run in the bucket of its first usage row in the range.
const sparks = async (userId: number, bounds: Bounds): Promise<Map<number, Array<number>>> => {
  const { size, start, count: buckets } = bounds.bucket;
  const rows = await sequelize.query<{ agentId: string; bucket: number; runs: string }>(
    `SELECT "agentId", floor(extract(epoch FROM "at" - $5::timestamptz) / $6)::int AS "bucket",
            count(*) AS "runs"
       FROM (SELECT s."agentId", min(u."createdAt") AS "at"
               FROM "usage" u JOIN "sessions" s ON s."id" = u."sessionId"
              WHERE ${IN_SPAN} AND s."agentId" IS NOT NULL
              GROUP BY u."sessionId", s."agentId") AS "first"
      GROUP BY 1, 2`,
    {
      bind: [
        ...spanBinds(userId, bounds),
        start.toISOString(),
        (size === 'hour' ? HOUR : DAY) / 1000,
      ],
      type: QueryTypes.SELECT,
    },
  );
  const out = new Map<number, Array<number>>();
  for (const row of rows) {
    const agentId = Number(row.agentId);
    const spark = out.get(agentId) ?? new Array<number>(buckets).fill(0);
    const at = Math.min(buckets - 1, Math.max(0, row.bucket));
    spark[at] = (spark[at] ?? 0) + Number(row.runs);
    out.set(agentId, spark);
  }
  return out;
};

interface ReviewerRow {
  agentId: string;
  finished: string;
  findings: string;
  found: string;
  rounds: string | null;
}

// The reviewer figures of every agent of the user's that ever verified a task (see the contract).
const reviewers = async (userId: number, bounds: Bounds): Promise<Map<number, ReviewerFigures>> => {
  const rows = await sequelize.query<ReviewerRow>(
    `WITH "runs" AS (SELECT DISTINCT u."sessionId" FROM "usage" u WHERE ${IN_SPAN}),
          "tv" AS (
            SELECT tv."agentId", tv."taskId", tv."verdict", tv."findings"
              FROM "taskVerifications" tv JOIN "runs" r ON r."sessionId" = tv."sessionId"
             WHERE tv."userId" = $1),
          "rounds" AS (
            SELECT x."agentId", avg(x."n") AS "rounds"
              FROM (SELECT v."agentId", v."taskId", count(*) AS "n"
                      FROM "taskVerifications" v
                      JOIN (SELECT DISTINCT "agentId", "taskId" FROM "tv") t
                        ON t."agentId" = v."agentId" AND t."taskId" = v."taskId"
                     WHERE v."userId" = $1
                     GROUP BY v."agentId", v."taskId") x
             GROUP BY x."agentId")
     SELECT r."agentId",
            count(*) FILTER (WHERE ${finishedRun('"tv"')}) AS "finished",
            coalesce(sum(cardinality("tv"."findings")) FILTER (WHERE ${finishedRun('"tv"')}), 0)
              AS "findings",
            count(*) FILTER (WHERE ${finishedRun('"tv"')} AND cardinality("tv"."findings") > 0)
              AS "found",
            min(rd."rounds") AS "rounds"
       FROM (SELECT DISTINCT "agentId" FROM "taskVerifications" WHERE "userId" = $1) r
       LEFT JOIN "tv" ON "tv"."agentId" = r."agentId"
       LEFT JOIN "rounds" rd ON rd."agentId" = r."agentId"
      GROUP BY r."agentId"`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map((row) => {
      const finished = Number(row.finished);
      const findings = Number(row.findings);
      return [
        Number(row.agentId),
        {
          findings,
          finished,
          perRun: finished === 0 ? null : findings / finished,
          foundAny: finished === 0 ? null : Number(row.found) / finished,
          rounds: row.rounds === null ? null : Number(row.rounds),
        },
      ];
    }),
  );
};

const totalsOf = (row: FigureRow): UsageTotals => ({
  runs: count(row.runs),
  tokens: count(row.input) + count(row.output) + count(row.cacheRead) + count(row.cacheWrite),
  secs: count(row.ms) / 1000,
  costMicros: count(row.cost),
});

const add = (a: UsageTotals, b: UsageTotals): UsageTotals => ({
  runs: a.runs + b.runs,
  tokens: a.tokens + b.tokens,
  secs: a.secs + b.secs,
  costMicros: a.costMicros + b.costMicros,
});

const NONE: UsageTotals = { runs: 0, tokens: 0, secs: 0, costMicros: 0 };

const agentsLens = async (userId: number, bounds: Bounds): Promise<Lens> => {
  const [groups, spark, reviewer, spread] = await Promise.all([
    figures(userId, bounds),
    sparks(userId, bounds),
    reviewers(userId, bounds),
    spreads(userId, bounds),
  ]);
  const total = groups.map(totalsOf).reduce(add, NONE);
  const noAgent = groups.find((group) => group.agentId === null);
  const breakdowns = new Map<number, Breakdown>();
  const rows: Array<AgentUsageRow> = [];
  for (const group of groups) {
    if (group.agentId === null || group.name === null || group.model === null) continue;
    if (group.effort === null) continue;
    const agentId = Number(group.agentId);
    const own = totalsOf(group);
    const ownSpread = spread.get(agentId);
    if (ownSpread === undefined) throw new Error('An agent row has no run to spread over');
    breakdowns.set(agentId, {
      input: count(group.input),
      output: count(group.output),
      cacheRead: count(group.cacheRead),
      cacheWrite: count(group.cacheWrite),
      thinking: count(group.thinking),
    });
    rows.push({
      key: String(agentId),
      name: group.name,
      ...own,
      spread: ownSpread,
      model: group.model,
      effort: group.effort,
      share: total.tokens === 0 ? 0 : own.tokens / total.tokens,
      spark: spark.get(agentId) ?? new Array<number>(bounds.bucket.count).fill(0),
      tokensPerRun: own.tokens / own.runs,
      secsPerRun: own.secs / own.runs,
      reviewer: reviewer.get(agentId) ?? null,
    });
  }
  rows.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  return {
    answer: {
      lens: 'agents',
      range: rangeOf(bounds),
      buckets: {
        size: bounds.bucket.size,
        start: bounds.bucket.start.toISOString(),
        count: bounds.bucket.count,
      },
      total,
      noAgent: noAgent === undefined ? NONE : totalsOf(noAgent),
      rows,
    },
    breakdowns,
  };
};

/** The Agents lens over the range. */
export const agentUsageRows = async (userId: number, bounds: Bounds): Promise<AgentUsageRows> =>
  (await agentsLens(userId, bounds)).answer;

const RUNS_SHOWN = 100;

interface RunRow {
  sessionId: string;
  at: Date;
  tokens: string;
  ms: string;
  total: string;
  chatId: string;
  chatTitle: string | null;
  round: number | null;
  verdict: 'pass' | 'fail' | 'none' | null;
  findings: number | null;
  taskId: string | null;
  taskTitle: string | null;
  live: boolean;
}

// The agent's runs in the range, newest first, with the chat each ran under (the root of its
// dispatch tree) and the card it worked on.
const runsOf = async (
  userId: number,
  agentId: number,
  bounds: Bounds,
): Promise<{ runs: Array<AgentUsageRun>; more: number }> => {
  const rows = await sequelize.query<RunRow>(
    `WITH RECURSIVE
       "r" AS (
         SELECT u."sessionId", min(u."createdAt") AS "at", sum(u."tokens") AS "tokens",
                sum(u."ms") AS "ms"
           FROM (SELECT u."sessionId", u."createdAt", ${TOKENS} AS "tokens", ${RESULT_MS} AS "ms"
                   FROM "usage" u WHERE ${IN_SPAN}) u
           JOIN "sessions" s ON s."id" = u."sessionId"
          WHERE s."agentId" = $5
          GROUP BY u."sessionId"),
       "page" AS (
         SELECT "r".*, count(*) OVER () AS "total" FROM "r"
          ORDER BY "at" DESC, "sessionId" LIMIT $6),
       ${tookBy('"page"')},
       "up" AS (
         SELECT p."sessionId" AS "start", s."id", s."parentSessionId", s."title", 0 AS "depth"
           FROM "page" p JOIN "sessions" s ON s."id" = p."sessionId"
         UNION ALL
         SELECT "up"."start", s."id", s."parentSessionId", s."title", "up"."depth" + 1
           FROM "up" JOIN "sessions" s ON s."id" = "up"."parentSessionId"
          WHERE "up"."depth" < 64),
       "root" AS (
         SELECT DISTINCT ON ("start") "start", "id", "title" FROM "up"
          ORDER BY "start", "depth" DESC)
     SELECT p."sessionId", p."at", p."tokens", p."ms", p."total",
            "root"."id" AS "chatId", "root"."title" AS "chatTitle",
            tv."round", tv."verdict", cardinality(tv."findings") AS "findings",
            t."id" AS "taskId", t."title" AS "taskTitle",
            ${liveOf('p."sessionId"')} AS "live"
       FROM "page" p
       JOIN "root" ON "root"."start" = p."sessionId"
       ${cardOf('p."sessionId"')}
      ORDER BY p."at" DESC, p."sessionId"`,
    { bind: [...spanBinds(userId, bounds), agentId, RUNS_SHOWN], type: QueryTypes.SELECT },
  );
  const total = rows[0] === undefined ? 0 : Number(rows[0].total);
  return {
    more: total - rows.length,
    runs: rows.map((row) => ({
      sessionId: row.sessionId,
      at: row.at.toISOString(),
      tokens: count(row.tokens),
      secs: count(row.ms) / 1000,
      live: row.live,
      chat: { sessionId: row.chatId, title: row.chatTitle },
      task:
        row.taskId === null || row.taskTitle === null
          ? null
          : { id: Number(row.taskId), title: row.taskTitle },
      verification:
        row.round === null
          ? null
          : { round: row.round, verdict: row.verdict, findings: row.findings ?? 0 },
    })),
  };
};

// The agent's findings across its finished verifications (a pass or fail verdict) in the range, grouped by their text.
const findingsOf = async (
  userId: number,
  agentId: number,
  bounds: Bounds,
): Promise<AgentUsageDetail['findings']> => {
  const rows = await sequelize.query<{ text: string; count: string }>(
    `SELECT f AS "text", count(*) AS "count"
       FROM "taskVerifications" tv CROSS JOIN LATERAL unnest(tv."findings") AS f
      WHERE tv."userId" = $1 AND tv."agentId" = $5 AND ${finishedRun('tv')}
        AND tv."sessionId" IN (SELECT DISTINCT u."sessionId" FROM "usage" u WHERE ${IN_SPAN})
      GROUP BY f
      ORDER BY count(*) DESC, f`,
    { bind: [...spanBinds(userId, bounds), agentId], type: QueryTypes.SELECT },
  );
  return rows.map(({ text, count: times }) => ({ text, count: Number(times) }));
};

/** One agent's detail over the range; another user's agent, or none, is a 404. */
export const agentUsageDetail = async (
  userId: number,
  agentId: number,
  bounds: Bounds,
): Promise<AgentUsageDetail> => {
  const agent = await Agent.findOne({
    where: { id: agentId, userId },
    attributes: ['id', 'name', 'defaultModel', 'defaultEffort'],
  });
  if (agent === null) throw new LibraryError('No such agent', 'notFound');
  const [lens, { runs, more }, findings] = await Promise.all([
    agentsLens(userId, bounds),
    runsOf(userId, agentId, bounds),
    findingsOf(userId, agentId, bounds),
  ]);
  return {
    range: lens.answer.range,
    agent: {
      id: agent.id,
      name: agent.name,
      model: agent.defaultModel,
      effort: agent.defaultEffort,
    },
    row: lens.answer.rows.find((row) => row.key === String(agentId)) ?? null,
    breakdown: lens.breakdowns.get(agentId) ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      thinking: 0,
    },
    runs,
    moreRuns: more,
    findings,
  };
};
