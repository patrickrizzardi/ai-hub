import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { claudeModel } from '../../../shared/validation/Claude';
import { missExpectedReasons } from '../../../shared/validation/SessionRequest';
import type { MissExpected } from '../../../shared/validation/SessionRequest';
import { contextBands } from '../../../shared/validation/UsageTabs';
import type {
  EfficiencyAlarm,
  EfficiencyFigures,
  EfficiencyMiss,
  EfficiencyRow,
  EfficiencyView,
  UsageEfficiency,
} from '../../../shared/validation/UsageTabs';
import { PLACE_COLUMNS, cardOf, placeWith, placeOf } from './attribution';
import type { PlaceColumns } from './attribution';
import type { Bounds, Span } from './range';
import { rangeOf } from './range';
import {
  IN_SPAN,
  LEAD,
  RUN_ACCOUNT,
  RUN_RESULT,
  SPAN_ACCOUNT,
  TOKENS,
  count,
  spanBinds,
  spreadColumns,
  spreadOf,
} from './sql';
import type { SpreadColumns } from './sql';
import { SPAN_RUNS, callSpan, runToolMs } from './tools';

/*
 * The Usage page's Efficiency tab (shared/validation/UsageTabs.ts UsageEfficiency): cache use, API
 * requests, time on the API and context, per agent or per model. Four GROUP BY queries carry the
 * figures, each grouped by agent, by model and as a whole at once: one per source (usage rows, runs,
 * API requests), and one summing time in tools over the runs that started in the range (tools.ts,
 * the Tools tab's runs). Two more find the agent each miss reason came most from (mostFrom) and list
 * the unexpected misses (alarmsOf); the range before reruns the usage and request queries for the
 * tiles' previous figures. Seven queries on a range with one before it, five on `all`. None runs
 * per row.
 */

type Model = (typeof claudeModel)[keyof typeof claudeModel];
const families: Array<Model> = Object.values(claudeModel);

// The family a request's model id names, as claude/usage.ts modelFamily reads it: the family name
// standing as its own word, and exactly one of them; null otherwise.
const familyOf = (expr: string): string => {
  const tests = families.map((family) => ({
    family,
    test: `(${expr} ~* '(^|[^a-z])${family}([^a-z]|$)')`,
  }));
  return `CASE WHEN (${tests.map(({ test }) => `${test}::int`).join(' + ')}) = 1 THEN
            CASE ${tests.map(({ family, test }) => `WHEN ${test} THEN '${family}'`).join(' ')} END
          END`;
};

const IN_REQUEST_SPAN = `($2::timestamptz IS NULL OR q."createdAt" >= $2::timestamptz)
   AND q."createdAt" < $3::timestamptz`;

/*
 * The CTEs every query here starts from, over the span's binds (sql.ts):
 *  - "u"    the account's usage rows in the span, with whether each is its result's lead row
 *  - "ran"  each run (a session with usage in the span): its agent (null with none, or another
 *           user's) and name, and its model, the one that spent most of its tokens in the span
 *  - "rq"   the API requests in the span of those runs whose run (the runs row) went to the
 *           account, with the request's model family and what a miss wrote again
 */
const BASE = `RECURSIVE
  "u" AS (
    SELECT u."sessionId", u."model"::text AS "model", ${TOKENS} AS "tokens",
           u."inputTokens" AS "input", u."outputTokens" AS "output",
           u."cacheReadTokens" AS "cacheRead", u."cacheCreationTokens" AS "cacheWrite",
           u."thinkingTokens" AS "thinking", u."webSearchRequests" AS "web",
           u."durationMs" AS "ms", u."durationApiMs" AS "apiMs", u."ttftMs" AS "ttft",
           u."numTurns" AS "turns", ${LEAD} AS "lead"
      FROM "usage" u WHERE ${IN_SPAN}),
  "ran" AS (
    SELECT DISTINCT ON (x."sessionId") x."sessionId", x."model" AS "runModel",
           ag."id" AS "agentId", ag."name" AS "agentName"
      FROM (SELECT "sessionId", "model", sum("tokens") AS "tokens" FROM "u" GROUP BY 1, 2) x
      JOIN "sessions" s ON s."id" = x."sessionId"
      LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
     ORDER BY x."sessionId", x."tokens" DESC, x."model"),
  "rr" AS (
    SELECT r."runId" FROM "runs" r JOIN "sessions" s ON s."id" = r."sessionId" ${RUN_RESULT}
     WHERE r."userId" = $1
       AND r."runId" IN (
         SELECT q."runId" FROM "sessionRequests" q JOIN "ran" ON "ran"."sessionId" = q."sessionId"
          WHERE ${IN_REQUEST_SPAN})
       AND ${RUN_ACCOUNT} = ${SPAN_ACCOUNT}),
  "rq" AS (
    SELECT q."sessionId", q."createdAt", ${familyOf('q."model"')} AS "model", "ran"."agentId",
           (q."inputTokens"::bigint + q."outputTokens" + q."cacheReadTokens"
              + q."cacheCreationTokens") AS "tokens",
           q."cacheCreationTokens" AS "cacheWrite", q."cacheCreation5mTokens" AS "w5",
           q."cacheCreation1hTokens" AS "w1", q."missAlarm" AS "alarm", q."missTokens",
           q."missExpected",
           coalesce(q."missTokens", q."cacheCreationTokens") AS "missed"
      FROM "sessionRequests" q
      JOIN "ran" ON "ran"."sessionId" = q."sessionId"
      JOIN "rr" ON "rr"."runId" = q."runId"
     WHERE ${IN_REQUEST_SPAN})`;

// Grouped three ways at once: by agent, by model (the source's own model column), and as a whole.
const groupings = (agent: string, model: string): string =>
  `${agent} AS "agentId", ${model} AS "model",
   GROUPING(${agent}) AS "byAgent", GROUPING(${model}) AS "byModel"`;
const groupedBy = (agent: string, model: string): string =>
  `GROUP BY GROUPING SETS ((${agent}), (${model}), ())`;

interface Grouped {
  agentId: string | null;
  model: string | null;
  // 0 when the row is grouped by that column, 1 when it is not
  byAgent: number;
  byModel: number;
}

// Which group a row is: an agent's (agentId null for no agent), a model's (null for a request
// whose model id names no family), or the whole.
type Group = { kind: 'agent' | 'model'; key: string | null } | { kind: 'all' };

const groupOf = (row: Grouped): Group => {
  if (Number(row.byAgent) === 0) return { kind: 'agent', key: row.agentId };
  if (Number(row.byModel) === 0) return { kind: 'model', key: row.model };
  return { kind: 'all' };
};

interface UsageGroupSql extends Grouped, SpreadColumns<'ttft'> {
  agentName: string | null;
  tokens: string;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  thinking: string;
  web: string;
  ms: string | null;
  apiMs: string | null;
}

// The usage rows' figures: tokens, cache, thinking, web searches, and per result its time and first
// token.
const usageGroups = async (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span,
): Promise<Array<UsageGroupSql>> =>
  sequelize.query<UsageGroupSql>(
    `WITH ${BASE}
     SELECT ${groupings('"ran"."agentId"', 'u."model"')}, max("ran"."agentName") AS "agentName",
            sum(u."tokens") AS "tokens", sum(u."input") AS "input", sum(u."output") AS "output",
            sum(u."cacheRead") AS "cacheRead", sum(u."cacheWrite") AS "cacheWrite",
            sum(u."thinking") AS "thinking", sum(u."web") AS "web",
            sum(u."ms") FILTER (WHERE u."lead") AS "ms",
            sum(u."apiMs") FILTER (WHERE u."lead") AS "apiMs",
            ${spreadColumns('u."ttft"', 'ttft', 'u."lead" AND u."ttft" IS NOT NULL')}
       FROM "u" JOIN "ran" ON "ran"."sessionId" = u."sessionId"
      ${groupedBy('"ran"."agentId"', 'u."model"')}`,
    { bind: spanBinds(userId, bounds, span), type: QueryTypes.SELECT },
  );

const BANDS: Record<(typeof contextBands)[number], string> = {
  under25: '"fill" < 0.25',
  '25to50': '"fill" >= 0.25 AND "fill" < 0.5',
  '50to75': '"fill" >= 0.5 AND "fill" < 0.75',
  '75to85': '"fill" >= 0.75 AND "fill" < 0.85',
  '85up': '"fill" >= 0.85',
};

type RunGroupSql = Grouped &
  SpreadColumns<'req'> &
  SpreadColumns<'tpq'> &
  SpreadColumns<'turns'> &
  SpreadColumns<'ctx'> &
  Record<(typeof contextBands)[number], string> & {
    runs: string;
    requests: string;
    turns: string;
    nudged: string;
  };

// The runs' figures: how many, their requests, turns and context, each spread over runs.
const runGroups = async (userId: number, bounds: Bounds): Promise<Array<RunGroupSql>> =>
  sequelize.query<RunGroupSql>(
    `WITH ${BASE},
       "perRun" AS (
         SELECT "ran"."sessionId", "ran"."agentId", "ran"."runModel",
                coalesce(q."n", 0) AS "requests", q."tokens" AS "reqTokens", t."turns",
                CASE WHEN s."contextWindow" > 0 AND s."contextTokens" IS NOT NULL
                     THEN s."contextTokens"::float8 / s."contextWindow" END AS "fill",
                s."contextNudgedAt" IS NOT NULL AS "nudged"
           FROM "ran"
           JOIN "sessions" s ON s."id" = "ran"."sessionId"
           JOIN (SELECT "sessionId", coalesce(sum("turns") FILTER (WHERE "lead"), 0) AS "turns"
                   FROM "u" GROUP BY 1) t ON t."sessionId" = "ran"."sessionId"
           LEFT JOIN (SELECT "sessionId", count(*) AS "n", sum("tokens") AS "tokens"
                        FROM "rq" GROUP BY 1) q ON q."sessionId" = "ran"."sessionId")
     SELECT ${groupings('"agentId"', '"runModel"')}, count(*) AS "runs",
            sum("requests") AS "requests",
            ${spreadColumns('nullif("requests", 0)', 'req')},
            ${spreadColumns('"reqTokens"::float8 / nullif("requests", 0)', 'tpq')},
            sum("turns") AS "turns", ${spreadColumns('"turns"', 'turns')},
            ${spreadColumns('"fill"', 'ctx')},
            count(*) FILTER (WHERE "nudged") AS "nudged",
            ${Object.entries(BANDS)
              .map(([band, test]) => `count(*) FILTER (WHERE ${test}) AS "${band}"`)
              .join(', ')}
       FROM "perRun"
      ${groupedBy('"agentId"', '"runModel"')}`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );

// A request counts as a miss for an expected reason when it wrote something again.
const missedFor = (reason: MissExpected): string => `"missExpected" = '${reason}' AND "missed" > 0`;

type RequestGroupSql = Grouped &
  Record<`n_${MissExpected}` | `t_${MissExpected}`, string> & {
    w5: string;
    w1: string;
    misses: string;
    missTokens: string;
    cacheWrites: string;
  };

// The API requests' figures: cache writes by lifetime, and misses by reason.
const requestGroups = async (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span,
): Promise<Array<RequestGroupSql>> =>
  sequelize.query<RequestGroupSql>(
    `WITH ${BASE}
     SELECT ${groupings('"agentId"', '"model"')},
            coalesce(sum("w5"), 0) AS "w5", coalesce(sum("w1"), 0) AS "w1",
            count(*) FILTER (WHERE "alarm") AS "misses",
            coalesce(sum("missTokens") FILTER (WHERE "alarm"), 0) AS "missTokens",
            coalesce(sum("cacheWrite"), 0) AS "cacheWrites",
            ${missExpectedReasons
              .map(
                (reason) =>
                  `count(*) FILTER (WHERE ${missedFor(reason)}) AS "n_${reason}",
                   coalesce(sum("missed") FILTER (WHERE ${missedFor(reason)}), 0) AS "t_${reason}"`,
              )
              .join(', ')}
       FROM "rq"
      ${groupedBy('"agentId"', '"model"')}`,
    { bind: spanBinds(userId, bounds, span), type: QueryTypes.SELECT },
  );

// The agent with the most requests of each miss reason.
const mostFrom = async (
  userId: number,
  bounds: Bounds,
): Promise<Map<string, { id: number; name: string }>> => {
  const rows = await sequelize.query<{ reason: string; agentId: string; agentName: string }>(
    `WITH ${BASE},
       "m" AS (
         SELECT CASE WHEN "alarm" THEN 'unexplained' ELSE "missExpected" END AS "reason",
                "agentId", count(*) AS "n"
           FROM "rq"
          WHERE "agentId" IS NOT NULL AND ("alarm" OR ("missExpected" IS NOT NULL AND "missed" > 0))
          GROUP BY 1, 2)
     SELECT DISTINCT ON (m."reason") m."reason", m."agentId", ag."name" AS "agentName"
       FROM "m" JOIN "agents" ag ON ag."id" = m."agentId"
      ORDER BY m."reason", m."n" DESC, m."agentId"`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.reason, { id: Number(row.agentId), name: row.agentName }]));
};

interface ToolGroupSql extends Grouped {
  agentName: string | null;
  toolMs: string | null;
}

/*
 * Time in tools per agent, per model and in all, over the runs that started in the range on the
 * account (tools.ts SPAN_RUNS): each run's union of its calls' intervals (runToolMs), the same
 * figure as the Tools tab's tiles.toolMs. A run's model is the one that spent most of its own tokens
 * (its session's usage rows from its start to the next run's start), the first by name on a tie.
 */
const toolGroups = async (userId: number, bounds: Bounds): Promise<Array<ToolGroupSql>> =>
  sequelize.query<ToolGroupSql>(
    `WITH RECURSIVE ${SPAN_RUNS},
       "k" AS (SELECT c."runId", c."id", ${callSpan('c."startedAt"', 'c."durationMs"', 'hr."endedAt"')}
                 FROM "hr" JOIN "toolCalls" c ON c."runId" = hr."runId"),
       ${runToolMs('"k"')}
     SELECT ${groupings('ag."id"', 'rm."model"')}, max(ag."name") AS "agentName",
            round(sum(rt."ms")) AS "toolMs"
       FROM "rt"
       JOIN "hr" ON hr."runId" = rt."runId"
       LEFT JOIN "agents" ag ON ag."id" = hr."agentId" AND ag."userId" = $1
       LEFT JOIN LATERAL (
         SELECT u."model"::text AS "model" FROM "usage" u
          WHERE u."sessionId" = hr."sessionId" AND u."createdAt" >= hr."startedAt"
            AND (hr."next" IS NULL OR u."createdAt" < hr."next")
          GROUP BY 1 ORDER BY sum(${TOKENS}) DESC, 1 LIMIT 1) rm ON true
      ${groupedBy('ag."id"', 'rm."model"')}`,
    { bind: spanBinds(userId, bounds), type: QueryTypes.SELECT },
  );

const ALARMS_SHOWN = 200;

interface AlarmSql extends PlaceColumns {
  at: Date;
  agentId: string | null;
  model: Model | null;
  tokens: string;
  total: string;
}

// The range's unexpected misses, newest first, with where each happened.
const alarmsOf = async (
  userId: number,
  bounds: Bounds,
): Promise<{ alarms: Array<EfficiencyAlarm>; more: number }> => {
  const rows = await sequelize.query<AlarmSql>(
    `WITH ${BASE},
       "page" AS (
         SELECT "sessionId", "createdAt", "agentId", "model", "missTokens",
                count(*) OVER () AS "total"
           FROM "rq" WHERE "alarm"
          ORDER BY "createdAt" DESC, "sessionId" LIMIT $5),
       ${placeWith('"page"')}
     SELECT p."sessionId", p."createdAt" AS "at", p."agentId", p."model",
            p."missTokens" AS "tokens", p."total", ${PLACE_COLUMNS}
       FROM "page" p
       JOIN "root" ON "root"."start" = p."sessionId"
       ${cardOf('p."sessionId"')}
      ORDER BY p."createdAt" DESC, p."sessionId"`,
    { bind: [...spanBinds(userId, bounds), ALARMS_SHOWN], type: QueryTypes.SELECT },
  );
  const total = rows[0] === undefined ? 0 : Number(rows[0].total);
  return {
    more: total - rows.length,
    alarms: rows.map((row) => ({
      at: row.at.toISOString(),
      agentId: row.agentId === null ? null : Number(row.agentId),
      model: row.model,
      tokens: count(row.tokens),
      place: placeOf(row),
    })),
  };
};

const rate = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

const NO_REQUESTS: Omit<RequestGroupSql, keyof Grouped> = {
  w5: '0',
  w1: '0',
  misses: '0',
  missTokens: '0',
  cacheWrites: '0',
  ...(Object.fromEntries(
    missExpectedReasons.flatMap((reason) => [
      [`n_${reason}`, '0'],
      [`t_${reason}`, '0'],
    ]),
  ) as Record<`n_${MissExpected}` | `t_${MissExpected}`, string>),
};

// Where a group's wall time went, from its wall, API and tool time in ms.
const timeOf = (
  ms: number,
  apiMs: number,
  toolMs: number,
): Pick<
  EfficiencyFigures,
  'secs' | 'apiSecs' | 'apiShare' | 'offApiSecs' | 'toolSecs' | 'otherWaitSecs'
> => ({
  secs: ms / 1000,
  apiSecs: apiMs / 1000,
  apiShare: rate(apiMs, ms),
  offApiSecs: (ms - apiMs) / 1000,
  toolSecs: toolMs / 1000,
  otherWaitSecs: Math.max(0, ms - apiMs - toolMs) / 1000,
});

// One group's figures from its three sources; a source with no row for the group counts nothing.
const figuresOf = (
  usage: UsageGroupSql | undefined,
  runs: RunGroupSql | undefined,
  requests: Omit<RequestGroupSql, keyof Grouped> = NO_REQUESTS,
  // time in tools in ms (toolGroups), 0 for a group with none
  toolMs = 0,
): EfficiencyFigures => {
  const n = (value: string | null | undefined): number => count(value ?? null);
  const input = n(usage?.input);
  const cacheRead = n(usage?.cacheRead);
  const cacheWrite = n(usage?.cacheWrite);
  const output = n(usage?.output);
  // a spread over the group's runs; null with none
  const perRun = (name: 'req' | 'tpq' | 'turns' | 'ctx'): EfficiencyFigures['context'] =>
    runs === undefined ? null : spreadOf(runs, name);
  return {
    runs: n(runs?.runs),
    tokens: n(usage?.tokens),
    cacheHit: rate(cacheRead, input + cacheRead + cacheWrite),
    cacheRead,
    cacheWrite5m: n(requests.w5),
    cacheWrite1h: n(requests.w1),
    misses: n(requests.misses),
    missTokens: n(requests.missTokens),
    expected: Object.fromEntries(
      missExpectedReasons.map((reason) => [reason, n(requests[`n_${reason}`])]),
    ),
    requests: {
      total: n(runs?.requests),
      perRun: perRun('req'),
    },
    tokensPerRequest: perRun('tpq'),
    turns: {
      total: n(runs?.turns),
      perRun: perRun('turns'),
    },
    thinkingShare: rate(n(usage?.thinking), output),
    ...timeOf(n(usage?.ms), n(usage?.apiMs), toolMs),
    firstTokenMs: usage === undefined ? null : spreadOf(usage, 'ttft'),
    context: perRun('ctx'),
    nudged: n(runs?.nudged),
    webSearches: n(usage?.web),
  };
};

// Rows of a query by group, keyed "agent:<id>", "agent:" (no agent), "model:<name>", "model:" (no
// family) and "all".
const byGroup = <Row extends Grouped>(rows: Array<Row>): Map<string, Row> => {
  const out = new Map<string, Row>();
  for (const row of rows) {
    const group = groupOf(row);
    out.set(group.kind === 'all' ? 'all' : `${group.kind}:${group.key ?? ''}`, row);
  }
  return out;
};

interface Tiles {
  cacheHit: number | null;
  misses: number;
  missTokens: number;
  apiShare: number | null;
  firstTokenMs: number | null;
}

const tilesOf = (
  usage: UsageGroupSql | undefined,
  requests: RequestGroupSql | undefined,
): Tiles => {
  const figures = figuresOf(usage, undefined, requests);
  return {
    cacheHit: figures.cacheHit,
    misses: figures.misses,
    missTokens: figures.missTokens,
    apiShare: figures.apiShare,
    firstTokenMs: figures.firstTokenMs?.median ?? null,
  };
};

// A group's time in tools in ms; 0 for a group whose runs made no call.
const toolMsOf = (tools: Map<string, ToolGroupSql>, key: string): number =>
  count(tools.get(key)?.toolMs ?? null);

interface Groups {
  usage: Map<string, UsageGroupSql>;
  runs: Map<string, RunGroupSql>;
  requests: Map<string, RequestGroupSql>;
  tools: Map<string, ToolGroupSql>;
}

// The rows of the view, most tokens first; a model with nothing in the range is left out.
const rowsOf = (
  view: EfficiencyView,
  { usage, runs, requests, tools }: Groups,
): Array<EfficiencyRow> => {
  const keys = new Set<string>();
  for (const key of [...usage.keys(), ...runs.keys(), ...tools.keys()]) {
    if (key.startsWith(`${view}:`) && key !== `${view}:`) keys.add(key);
  }
  const rows: Array<EfficiencyRow> = [];
  for (const key of keys) {
    const own = figuresOf(usage.get(key), runs.get(key), requests.get(key), toolMsOf(tools, key));
    if (own.tokens === 0 && own.runs === 0 && own.secs === 0 && own.toolSecs === 0) continue;
    const id = key.slice(view.length + 1);
    const name = usage.get(key)?.agentName ?? tools.get(key)?.agentName ?? id;
    rows.push({ key: id, name: view === 'agent' ? name : id, ...own });
  }
  return rows.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
};

// Every miss reason over the range's requests, the expected ones first.
const missesOf = (
  whole: RequestGroupSql | undefined,
  most: Map<string, { id: number; name: string }>,
): Array<EfficiencyMiss> => {
  const n = (value: string | undefined): number => count(value ?? null);
  const cacheWrites = n(whole?.cacheWrites);
  return [
    ...missExpectedReasons.map((reason) => ({
      reason,
      requests: n(whole?.[`n_${reason}`]),
      tokens: n(whole?.[`t_${reason}`]),
    })),
    { reason: 'unexplained' as const, requests: n(whole?.misses), tokens: n(whole?.missTokens) },
  ].map((miss) => ({
    ...miss,
    perMiss: rate(miss.tokens, miss.requests),
    share: rate(miss.tokens, cacheWrites),
    mostFrom: most.get(miss.reason) ?? null,
  }));
};

// Tokens by model, most first, with each one's share of the whole.
const modelMixOf = (usage: Map<string, UsageGroupSql>): UsageEfficiency['modelMix'] => {
  const total = count(usage.get('all')?.tokens ?? null);
  return families
    .map((model) => ({ model, tokens: count(usage.get(`model:${model}`)?.tokens ?? null) }))
    .filter(({ tokens }) => tokens > 0)
    .map(({ model, tokens }) => ({ model, tokens, share: tokens / total }))
    .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
};

// A tile from the range's figure and the previous range's (null for `all`).
const tile = <Value>(
  now: Value,
  before: Value | null,
): { value: Value; previous: Value | null } => ({
  value: now,
  previous: before,
});

/** The Efficiency tab over the range, per agent or per model. */
export const usageEfficiency = async (
  userId: number,
  bounds: Bounds,
  view: EfficiencyView,
): Promise<UsageEfficiency> => {
  const { previous } = bounds;
  const [usage, runs, requests, tools, most, { alarms, more }, before] = await Promise.all([
    usageGroups(userId, bounds, bounds).then(byGroup),
    runGroups(userId, bounds).then(byGroup),
    requestGroups(userId, bounds, bounds).then(byGroup),
    toolGroups(userId, bounds).then(byGroup),
    mostFrom(userId, bounds),
    alarmsOf(userId, bounds),
    previous === null
      ? null
      : Promise.all([
          usageGroups(userId, bounds, previous).then(byGroup),
          requestGroups(userId, bounds, previous).then(byGroup),
        ]).then(([u, r]) => tilesOf(u.get('all'), r.get('all'))),
  ]);
  const now = tilesOf(usage.get('all'), requests.get('all'));
  const whole = figuresOf(usage.get('all'), runs.get('all'), undefined, toolMsOf(tools, 'all'));
  const allRuns = runs.get('all');
  return {
    view,
    range: rangeOf(bounds),
    tiles: {
      cacheHit: tile(now.cacheHit, before?.cacheHit ?? null),
      misses: tile(now.misses, before?.misses ?? null),
      missTokens: now.missTokens,
      apiShare: tile(now.apiShare, before?.apiShare ?? null),
      firstTokenMs: tile(now.firstTokenMs, before?.firstTokenMs ?? null),
    },
    rows: rowsOf(view, { usage, runs, requests, tools }),
    noAgent:
      view === 'agent'
        ? figuresOf(
            usage.get('agent:'),
            runs.get('agent:'),
            requests.get('agent:'),
            toolMsOf(tools, 'agent:'),
          )
        : null,
    time: { secs: whole.secs, apiSecs: whole.apiSecs, toolSecs: whole.toolSecs },
    misses: missesOf(requests.get('all'), most),
    cacheWrites: count(requests.get('all')?.cacheWrites ?? null),
    modelMix: modelMixOf(usage),
    contextBands: contextBands.map((band) => ({ band, runs: count(allRuns?.[band] ?? null) })),
    alarms,
    moreAlarms: more,
  };
};
