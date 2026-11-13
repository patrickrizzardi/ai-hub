import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  UsageBashRow,
  UsageTestProject,
  UsageToolCall,
  UsageToolRow,
  UsageTools,
} from '../../../shared/validation/UsageTools';
import { PLACE_COLUMNS, cardOf, placeWith, placeOf } from './attribution';
import type { PlaceColumns } from './attribution';
import type { Bounds, Span } from './range';
import { rangeOf } from './range';
import { RUN_ACCOUNT, RUN_RESULT, SPAN_ACCOUNT, count, spanBinds, spreadColumns } from './sql';
import type { SpreadColumns } from './sql';
import { bucketsOf } from './trends';

/*
 * The Usage page's Tools tab (shared/validation/UsageTools.ts UsageTools): every tool call
 * (toolCalls, migration 98) of the runs that started in the range on the account, per tool, per
 * group of Bash commands, and as test runs per project. Five statements, each one pass over the
 * range's calls: the tiles for the range and for the range before, every grouped figure at once
 * (UNION ALL of GROUP BYs over one materialized CTE), the side panels' call lists, and the test
 * runs' list with where each ran. None runs per row.
 */

/*
 * "hr": the user's runs that started in the span on the account (sql.ts RUN_ACCOUNT), with their
 * session's agent and project as stored, and the start of the session's next run (null for its
 * latest). Binds as IN_SPAN's. The Efficiency tab's time in tools reads the same runs.
 */
export const SPAN_RUNS = `"hr" AS (
  SELECT r."runId", r."sessionId", r."startedAt", r."endedAt", nx."next",
         s."agentId", s."projectId"
    FROM "runs" r
    JOIN "sessions" s ON s."id" = r."sessionId"
    ${RUN_RESULT}
   WHERE r."userId" = $1
     AND ($2::timestamptz IS NULL OR r."startedAt" >= $2::timestamptz)
     AND r."startedAt" < $3::timestamptz
     AND ${RUN_ACCOUNT} = ${SPAN_ACCOUNT})`;

/*
 * "rt": per run of `calls` (a CTE with "runId", "id", and each call's start "s" and end "e" in epoch
 * milliseconds), the time at least one of its calls was running, in ms: the length of the union of
 * the calls' intervals. Calls are taken in start order; a call that starts after every earlier
 * call has ended opens a new stretch, and each stretch runs from its first start to its last end.
 */
export const runToolMs = (calls: string): string => `"rt" AS (
  SELECT i."runId", sum(i."hi" - i."lo") AS "ms"
    FROM (SELECT x."runId", min(x."s") AS "lo", max(x."e") AS "hi"
            FROM (SELECT y.*, count(*) FILTER (WHERE y."prev" IS NULL OR y."s" > y."prev")
                                OVER (PARTITION BY y."runId" ORDER BY y."s", y."e", y."id"
                                      ROWS UNBOUNDED PRECEDING) AS "stretch"
                    FROM (SELECT k."runId", k."id", k."s", k."e",
                                 max(k."e") OVER (PARTITION BY k."runId" ORDER BY k."s", k."e", k."id"
                                                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
                                   AS "prev"
                            FROM ${calls} k) y) x
           GROUP BY x."runId", x."stretch") i
   GROUP BY i."runId")`;

/*
 * A call's start and end in epoch milliseconds, for runToolMs: `startedAt` and `ms` are the
 * expressions for its start and its duration, `runEnd` its run's end (null while the run is open,
 * which then ends at the range's end, $3, as the Tools tab's wallMs does). Both are cut at the run's
 * end: a call is placed in the run its start falls in, and a call whose result came after its run
 * ended would otherwise carry the run's time in tools past its wall time. In float8, which holds an
 * epoch millisecond exactly and sorts a fifth faster than numeric (measured over 500,000 calls).
 */
export const callSpan = (startedAt: string, ms: string, runEnd: string): string => {
  const start = `extract(epoch FROM ${startedAt})::float8 * 1000`;
  const end = `extract(epoch FROM coalesce(${runEnd}, $3::timestamptz))::float8 * 1000`;
  return `least(${start}, ${end}) AS "s", least(${start} + ${ms}, ${end}) AS "e"`;
};

/*
 * "c": the calls of "hr"'s runs, with the run's start, and the session's agent and project when they
 * are the user's (null otherwise). Labels are left out, and read only for the calls a list shows.
 */
const CALLS = `"c" AS MATERIALIZED (
  SELECT c."id", c."runId", c."sessionId", c."name", c."durationMs" AS "ms", c."isError",
         c."bashGroup", c."testKey", c."startedAt", hr."startedAt" AS "runStart",
         hr."endedAt" AS "runEnd",
         ag."id" AS "agentId", ag."name" AS "agentName", p."id" AS "projectId",
         p."name" AS "projectName"
    FROM "hr"
    JOIN "toolCalls" c ON c."runId" = hr."runId"
    LEFT JOIN "agents" ag ON ag."id" = hr."agentId" AND ag."userId" = $1
    LEFT JOIN "projects" p ON p."id" = hr."projectId" AND p."userId" = $1)`;

const BASE = `RECURSIVE ${SPAN_RUNS}, ${CALLS}`;

const HUB_PREFIX = 'mcp__hub__';
const SLOWEST_SHOWN = 8;
const LATEST_SHOWN = 40;
const SLOW_TOOL_CALLS = 5;

interface TilesSql {
  calls: string;
  callMs: string;
  errors: string;
  toolMs: string | null;
  wallMs: string | null;
}

// The tiles' figures over `span`.
const tilesOver = async (
  userId: number,
  bounds: Bounds,
  span: Bounds | Span,
): Promise<TilesSql> => {
  const [row] = await sequelize.query<TilesSql>(
    `WITH ${BASE},
       "k" AS (SELECT c."runId", c."id", ${callSpan('c."startedAt"', 'c."ms"', 'c."runEnd"')} FROM "c"),
       ${runToolMs('"k"')}
     SELECT (SELECT count(*) FROM "c") AS "calls",
            (SELECT coalesce(sum("ms"), 0) FROM "c") AS "callMs",
            (SELECT count(*) FILTER (WHERE "isError") FROM "c") AS "errors",
            (SELECT round(sum("ms")) FROM "rt") AS "toolMs",
            (SELECT round(sum(extract(epoch FROM coalesce("endedAt", $3::timestamptz) - "startedAt")
                              * 1000)) FROM "hr") AS "wallMs"`,
    { bind: spanBinds(userId, bounds, span), type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('The tiles query returned no row');
  return row;
};

const kinds = [
  'tool',
  'toolAgent',
  'test',
  'projectAll',
  'testBucket',
  'testCommand',
  'bash',
] as const;
type Kind = (typeof kinds)[number];

type GroupSql = SpreadColumns<'ms'> & {
  kind: Kind;
  k1: string | null;
  k2: string | null;
  // the agent's or the project's name, for a group keyed by one
  name: string | null;
  bucket: number | null;
  n: string;
  total: string;
  max: number;
  errors: string;
  slowestLabel: string | null;
};

// One GROUP BY over "c" for UNION ALL: its kind, up to two keys and a bucket, and the figures.
const branch = (
  kind: Kind,
  {
    k1,
    k2 = 'NULL',
    name = 'NULL',
    bucket = 'NULL',
    where = 'true',
    slowest = false,
  }: {
    k1: string;
    k2?: string;
    name?: string;
    bucket?: string;
    where?: string;
    slowest?: boolean;
  },
): string =>
  `SELECT '${kind}'::text AS "kind", ${k1}::text AS "k1", ${k2}::text AS "k2",
          max(${name})::text AS "name", ${bucket}::int AS "bucket", count(*) AS "n", sum(c."ms") AS "total",
          max(c."ms") AS "max", count(*) FILTER (WHERE c."isError") AS "errors",
          ${spreadColumns('c."ms"', 'ms')},
          ${slowest ? '(array_agg(c."id" ORDER BY c."ms" DESC, c."startedAt", c."id"))[1]' : 'NULL::bigint'}
            AS "slowestId"
     FROM "c" WHERE ${where}
    GROUP BY 2, 3, 5`;

const TEST = 'c."testKey" IS NOT NULL';

// Every grouped figure of the tab, by kind; $5 the buckets' starts.
const groupsOf = async (
  userId: number,
  bounds: Bounds,
  starts: Array<Date>,
): Promise<Array<GroupSql>> =>
  sequelize.query<GroupSql>(
    `WITH ${BASE},
       "g" AS (
         ${branch('tool', { k1: 'c."name"' })}
         UNION ALL ${branch('toolAgent', { k1: 'c."name"', k2: 'c."agentId"', name: 'c."agentName"' })}
         UNION ALL ${branch('test', { k1: 'c."projectId"', name: 'c."projectName"', where: TEST })}
         UNION ALL ${branch('projectAll', { k1: 'c."projectId"' })}
         UNION ALL ${branch('testBucket', {
           k1: 'c."projectId"',
           bucket: 'greatest(1, width_bucket(c."runStart", $5::timestamptz[]))',
           where: TEST,
         })}
         UNION ALL ${branch('testCommand', { k1: 'c."projectId"', k2: 'c."testKey"', where: TEST })}
         UNION ALL ${branch('bash', { k1: 'c."bashGroup"', where: `c."name" = 'Bash'`, slowest: true })})
     SELECT g.*, t."label" AS "slowestLabel"
       FROM "g" LEFT JOIN "toolCalls" t ON t."id" = g."slowestId"`,
    {
      bind: [...spanBinds(userId, bounds), starts.map((at) => at.toISOString())],
      type: QueryTypes.SELECT,
    },
  );

interface CallSql {
  kind: 'tool' | 'bash' | 'test';
  k: string | null;
  sessionId: string;
  at: Date;
  ms: number;
  isError: boolean;
  label: string;
  agentId: string | null;
  agentName: string | null;
  projectId: string | null;
  projectName: string | null;
}

// A call's columns for a list, from toolCalls `tc` and the session's agent `ag` and project `pr`.
const CALL_COLUMNS = `tc."sessionId", tc."startedAt" AS "at", tc."durationMs" AS "ms", tc."isError",
       tc."label", ag."id" AS "agentId", ag."name" AS "agentName", pr."id" AS "projectId",
       pr."name" AS "projectName"`;

const CALL_JOINS = `JOIN "toolCalls" tc ON tc."id" = p."id"
       JOIN "sessions" s ON s."id" = tc."sessionId"
       LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1
       LEFT JOIN "projects" pr ON pr."id" = s."projectId" AND pr."userId" = $1`;

// Each tool's slowest calls and each Bash group's newest.
const listsOf = async (userId: number, bounds: Bounds): Promise<Array<CallSql>> =>
  sequelize.query<CallSql>(
    `WITH ${BASE},
       "p" AS (
         SELECT 'tool'::text AS "kind", x."k", x."id", x."rank"
           FROM (SELECT c."name" AS "k", c."id",
                        row_number() OVER (PARTITION BY c."name"
                                           ORDER BY c."ms" DESC, c."startedAt", c."id") AS "rank"
                   FROM "c") x
          WHERE x."rank" <= $5
         UNION ALL
         SELECT 'bash', x."k", x."id", x."rank"
           FROM (SELECT c."bashGroup" AS "k", c."id",
                        row_number() OVER (PARTITION BY c."bashGroup"
                                           ORDER BY c."startedAt" DESC, c."id" DESC) AS "rank"
                   FROM "c" WHERE c."name" = 'Bash') x
          WHERE x."rank" <= $6)
     SELECT p."kind", p."k", ${CALL_COLUMNS}
       FROM "p" ${CALL_JOINS}
      ORDER BY p."kind", p."k", p."rank"`,
    {
      bind: [...spanBinds(userId, bounds), SLOWEST_SHOWN, LATEST_SHOWN],
      type: QueryTypes.SELECT,
    },
  );

// Each project's slowest test runs, newest first, with where each ran.
const testRunsOf = async (userId: number, bounds: Bounds): Promise<Array<CallSql & PlaceColumns>> =>
  sequelize.query<CallSql & PlaceColumns>(
    `WITH ${BASE},
       "p" AS (
         SELECT x."k", x."id", x."sessionId"
           FROM (SELECT c."projectId"::text AS "k", c."id", c."sessionId",
                        row_number() OVER (PARTITION BY c."projectId"
                                           ORDER BY c."ms" DESC, c."startedAt", c."id") AS "rank"
                   FROM "c" WHERE ${TEST}) x
          WHERE x."rank" <= $5),
       ${placeWith('"p"')}
     SELECT 'test' AS "kind", p."k", ${CALL_COLUMNS}, ${PLACE_COLUMNS}
       FROM "p" ${CALL_JOINS}
       JOIN "root" ON "root"."start" = tc."sessionId"
       ${cardOf('tc."sessionId"')}
      ORDER BY p."k", tc."startedAt" DESC, tc."id" DESC`,
    { bind: [...spanBinds(userId, bounds), SLOWEST_SHOWN], type: QueryTypes.SELECT },
  );

const callOf = (row: CallSql): UsageToolCall => ({
  at: row.at.toISOString(),
  sessionId: row.sessionId,
  agent:
    row.agentId === null || row.agentName === null
      ? null
      : { id: Number(row.agentId), name: row.agentName },
  project:
    row.projectId === null || row.projectName === null
      ? null
      : { id: Number(row.projectId), name: row.projectName },
  ms: row.ms,
  isError: row.isError,
  label: row.label,
});

const rate = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

// A group's spread; every group has at least one call, so it is always set.
const spreadOfGroup = (row: GroupSql): { avg: number; median: number; p95: number } => ({
  avg: Number(row.msAvg),
  median: Number(row.msMed),
  p95: Number(row.msP95),
});

// The lists' rows by kind and key ('' for a null key), in the order the query gave them.
const listed = <Row extends CallSql>(rows: Array<Row>): Map<string, Array<Row>> => {
  const out = new Map<string, Array<Row>>();
  for (const row of rows) {
    const key = `${row.kind}:${row.k ?? ''}`;
    const list = out.get(key) ?? [];
    list.push(row);
    out.set(key, list);
  }
  return out;
};

const byKind = (groups: Array<GroupSql>, kind: Kind): Array<GroupSql> =>
  groups.filter((row) => row.kind === kind);

const agentOf = (id: string | null, name: string | null): UsageToolCall['agent'] =>
  id === null || name === null ? null : { id: Number(id), name };

const toolsOf = (
  groups: Array<GroupSql>,
  lists: Map<string, Array<CallSql>>,
  callMs: number,
): Array<UsageToolRow> => {
  const agents = byKind(groups, 'toolAgent');
  return byKind(groups, 'tool')
    .map((row) => {
      const name = row.k1 ?? '';
      const totalMs = count(row.total);
      return {
        name,
        hub: name.startsWith(HUB_PREFIX),
        calls: count(row.n),
        totalMs,
        ms: spreadOfGroup(row),
        errorRate: count(row.errors) / count(row.n),
        share: rate(totalMs, callMs),
        slowest: (lists.get(`tool:${name}`) ?? []).map(callOf),
        perAgent: agents
          .filter((a) => a.k1 === row.k1)
          .map((a) => ({
            agent: agentOf(a.k2, a.name),
            calls: count(a.n),
            totalMs: count(a.total),
          }))
          .sort(
            (a, b) =>
              b.totalMs - a.totalMs || (a.agent?.name ?? '').localeCompare(b.agent?.name ?? ''),
          ),
      };
    })
    .sort((a, b) => b.totalMs - a.totalMs || a.name.localeCompare(b.name));
};

const bashOf = (groups: Array<GroupSql>, lists: Map<string, Array<CallSql>>): Array<UsageBashRow> =>
  byKind(groups, 'bash')
    .map((row) => {
      const group = row.k1 ?? '';
      return {
        group,
        calls: count(row.n),
        totalMs: count(row.total),
        ms: spreadOfGroup(row),
        errorRate: count(row.errors) / count(row.n),
        slowestLabel: row.slowestLabel ?? '',
        latest: (lists.get(`bash:${group}`) ?? []).map(callOf),
      };
    })
    .sort((a, b) => b.totalMs - a.totalMs || a.group.localeCompare(b.group));

const testsOf = (
  groups: Array<GroupSql>,
  runs: Map<string, Array<CallSql & PlaceColumns>>,
  buckets: number,
): Array<UsageTestProject> => {
  const key = (row: GroupSql): string => row.k1 ?? '';
  const projectMs = new Map(
    byKind(groups, 'projectAll').map((row) => [key(row), count(row.total)]),
  );
  const perBucket = new Map<string, Array<number>>();
  for (const row of byKind(groups, 'testBucket')) {
    const list = perBucket.get(key(row)) ?? Array.from({ length: buckets }, () => 0);
    const at = Math.min(buckets, row.bucket ?? 1) - 1;
    list[at] = (list[at] ?? 0) + count(row.total);
    perBucket.set(key(row), list);
  }
  const commands = byKind(groups, 'testCommand');
  return byKind(groups, 'test')
    .map((row) => {
      const totalMs = count(row.total);
      const runCount = count(row.n);
      return {
        projectId: row.k1 === null ? null : Number(row.k1),
        name: row.name,
        runs: runCount,
        totalMs,
        ms: spreadOfGroup(row),
        slowestMs: Number(row.max),
        failureRate: count(row.errors) / runCount,
        share: rate(totalMs, projectMs.get(key(row)) ?? 0),
        perBucket: perBucket.get(key(row)) ?? Array.from({ length: buckets }, () => 0),
        commands: commands
          .filter((c) => c.k1 === row.k1)
          .map((c) => ({
            key: c.k2 ?? '',
            runs: count(c.n),
            medianMs: Number(c.msMed),
            slowestMs: Number(c.max),
          }))
          .sort((a, b) => b.medianMs - a.medianMs || a.key.localeCompare(b.key)),
        slowest: (runs.get(`test:${key(row)}`) ?? []).map((run) => ({
          ...callOf(run),
          place: placeOf(run),
        })),
      };
    })
    .sort(
      (a, b) =>
        b.totalMs - a.totalMs ||
        (a.name ?? '').localeCompare(b.name ?? '') ||
        (a.projectId ?? 0) - (b.projectId ?? 0),
    );
};

// The tool with the highest 95th percentile among tools with at least SLOW_TOOL_CALLS calls.
const slowestOf = (tools: Array<UsageToolRow>): UsageTools['tiles']['slowest'] => {
  const [top] = tools
    .filter((tool) => tool.calls >= SLOW_TOOL_CALLS)
    .sort((a, b) => b.ms.p95 - a.ms.p95 || a.name.localeCompare(b.name));
  return top === undefined ? null : { name: top.name, p95Ms: top.ms.p95, calls: top.calls };
};

/** The Tools tab over the range. */
export const usageTools = async (userId: number, bounds: Bounds): Promise<UsageTools> => {
  const buckets = await bucketsOf(bounds);
  const [now, before, groups, lists, testRuns] = await Promise.all([
    tilesOver(userId, bounds, bounds),
    bounds.previous === null ? null : tilesOver(userId, bounds, bounds.previous),
    groupsOf(
      userId,
      bounds,
      buckets.map((bucket) => bucket.from),
    ),
    listsOf(userId, bounds).then(listed),
    testRunsOf(userId, bounds).then(listed),
  ]);
  const callMs = count(now.callMs);
  const tools = toolsOf(groups, lists, callMs);
  return {
    range: rangeOf(bounds),
    size: bounds.bucket.size,
    buckets: buckets.map((bucket) => ({
      from: bucket.from.toISOString(),
      to: bucket.to.toISOString(),
    })),
    tiles: {
      calls: { value: count(now.calls), previous: before === null ? null : count(before.calls) },
      toolMs: {
        value: count(now.toolMs),
        previous: before === null ? null : count(before.toolMs),
      },
      callMs,
      wallMs: count(now.wallMs),
      slowest: slowestOf(tools),
      errorRate: {
        value: rate(count(now.errors), count(now.calls)),
        previous: before === null ? null : rate(count(before.errors), count(before.calls)),
      },
    },
    tests: testsOf(groups, testRuns, buckets.length),
    tools,
    bash: bashOf(groups, lists),
  };
};
