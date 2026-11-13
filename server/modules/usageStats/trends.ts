import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type {
  TrendBucket,
  TrendMetric,
  TrendRow,
  TrendSplit,
  UsageTrends,
} from '../../../shared/validation/UsageTabs';
import type { Bounds, Span } from './range';
import { rangeOf } from './range';
import { IN_SPAN, RESULT_MS, TOKENS, finishedRun, spanBinds } from './sql';

/*
 * The Usage page's Trends tab (shared/validation/UsageTabs.ts UsageTrends): one metric per bucket of
 * the range, split by agent or by model, against the same buckets a week earlier and the range
 * before. The buckets are worked out by the database in the caller's time zone; each figure is one
 * GROUP BY that places its rows with width_bucket over the buckets' starts.
 */

export interface BucketSql {
  from: Date;
  to: Date;
  earlierFrom: Date;
  earlierTo: Date;
}

// The range's buckets: local days in `tz` (an hour each for `today`), cut to the range, each with
// the same stretch 7 local days earlier.
export const bucketsOf = async (bounds: Bounds): Promise<Array<BucketSql>> => {
  const start = bounds.from ?? bounds.bucket.start;
  const earlier = (expr: string): string =>
    `((${expr}) AT TIME ZONE $3::text - interval '7 days') AT TIME ZONE $3::text`;
  const series =
    bounds.bucket.size === 'hour'
      ? `SELECT h AS "at", h + interval '1 hour' AS "next"
           FROM generate_series($1::timestamptz, $2::timestamptz, interval '1 hour') h`
      : `SELECT d AT TIME ZONE $3::text AS "at", (d + interval '1 day') AT TIME ZONE $3::text AS "next"
           FROM generate_series(date_trunc('day', $1::timestamptz AT TIME ZONE $3::text),
                                $2::timestamptz AT TIME ZONE $3::text, interval '1 day') d`;
  return sequelize.query<BucketSql>(
    `SELECT b."from", b."to", ${earlier('b."from"')} AS "earlierFrom",
            ${earlier('b."to"')} AS "earlierTo"
       FROM (SELECT greatest(x."at", $1::timestamptz) AS "from",
                    least(x."next", $2::timestamptz) AS "to"
               FROM (${series}) x) b
      WHERE b."from" < b."to"
      ORDER BY b."from"`,
    {
      bind: [start.toISOString(), bounds.to.toISOString(), bounds.tz],
      type: QueryTypes.SELECT,
    },
  );
};

/*
 * The SQL of one metric over a span, for $5 the buckets' starts: one row per bucket (1-based, as
 * width_bucket numbers them) and key, with the key's name. A key is an agent's id (null for
 * sessions with no agent) or a model's name.
 */
const metricSql = (metric: TrendMetric, split: TrendSplit): string => {
  const agent = `LEFT JOIN "agents" ag ON ag."id" = s."agentId" AND ag."userId" = $1`;
  if (metric === 'tokens' || metric === 'time') {
    const value = metric === 'tokens' ? TOKENS : RESULT_MS;
    // a result's time goes to its lead row's model, which RESULT_MS puts it on
    const key = split === 'agent' ? 'ag."id"' : 'u."model"::text';
    return `SELECT width_bucket(u."createdAt", $5::timestamptz[]) AS "bucket", ${key} AS "key",
                   max(${split === 'agent' ? 'ag."name"' : 'u."model"::text'}) AS "name",
                   sum(u."value") AS "value"
              FROM (SELECT u.*, ${value} AS "value" FROM "usage" u WHERE ${IN_SPAN}) u
              JOIN "sessions" s ON s."id" = u."sessionId"
              ${agent}
             GROUP BY 1, 2`;
  }
  // runs and findings: each run (a session with usage in the span) at its first usage row in the
  // span, with its model the one that spent most of its tokens there (the first by name on a tie)
  // a run's findings: those of its finished verifications (a pass or fail verdict; a 'none' run reviewed nothing)
  const value = metric === 'runs' ? '1' : 'coalesce(f."findings", 0)';
  const key = split === 'agent' ? 'ag."id"' : 'r."model"';
  return `WITH "per" AS (
              SELECT u."sessionId", u."model"::text AS "model", min(u."createdAt") AS "at",
                     sum(${TOKENS}) AS "tokens"
                FROM "usage" u WHERE ${IN_SPAN}
               GROUP BY 1, 2),
            "r" AS (
              SELECT DISTINCT ON ("sessionId") "sessionId", "model",
                     min("at") OVER (PARTITION BY "sessionId") AS "at"
                FROM "per" ORDER BY "sessionId", "tokens" DESC, "model"),
            "f" AS (
              SELECT tv."sessionId", sum(cardinality(tv."findings")) AS "findings"
                FROM "taskVerifications" tv
               WHERE tv."userId" = $1 AND ${finishedRun('tv')}
                 AND tv."sessionId" IN (SELECT "sessionId" FROM "r")
               GROUP BY 1)
          SELECT width_bucket(r."at", $5::timestamptz[]) AS "bucket", ${key} AS "key",
                 max(${split === 'agent' ? 'ag."name"' : 'r."model"'}) AS "name",
                 sum(${value}) AS "value"
            FROM "r"
            JOIN "sessions" s ON s."id" = r."sessionId"
            LEFT JOIN "f" ON f."sessionId" = r."sessionId"
            ${agent}
           GROUP BY 1, 2`;
};

interface MetricRow {
  bucket: number;
  key: string | null;
  name: string | null;
  value: string;
}

// What a read of the tab asks for.
interface Ask {
  userId: number;
  bounds: Bounds;
  metric: TrendMetric;
  split: TrendSplit;
}

// The metric over `span`, per bucket of `starts` and key.
const metricOver = async (ask: Ask, span: Span, starts: Array<Date>): Promise<Array<MetricRow>> =>
  sequelize.query<MetricRow>(metricSql(ask.metric, ask.split), {
    bind: [...spanBinds(ask.userId, ask.bounds, span), starts.map((at) => at.toISOString())],
    type: QueryTypes.SELECT,
  });

// The time metric is summed in ms and answered in seconds.
const scaleOf = (metric: TrendMetric): number => (metric === 'time' ? 1000 : 1);

interface Spread {
  // per bucket index (0-based), the whole and each key's part (key '' for no agent)
  perBucket: Array<Map<string, number>>;
  names: Map<string, string>;
}

const spreadOver = (rows: Array<MetricRow>, buckets: number, scale: number): Spread => {
  const perBucket = Array.from({ length: buckets }, () => new Map<string, number>());
  const names = new Map<string, string>();
  for (const row of rows) {
    const at = perBucket[row.bucket - 1];
    if (at === undefined) continue;
    const key = row.key === null ? '' : String(row.key);
    at.set(key, (at.get(key) ?? 0) + Number(row.value) / scale);
    if (row.name !== null) names.set(key, row.name);
  }
  return { perBucket, names };
};

const sumOf = (parts: Map<string, number>): number => {
  let total = 0;
  for (const value of parts.values()) total += value;
  return total;
};

// The metric over the buckets, over the same stretches a week earlier, and over the range before.
const readings = async (
  ask: Ask,
  buckets: Array<BucketSql>,
): Promise<[Array<MetricRow>, Array<MetricRow>, Array<MetricRow> | null]> => {
  const [first] = buckets;
  const last = buckets.at(-1);
  const { previous } = ask.bounds;
  const before = previous === null ? null : metricOver(ask, previous, [previous.from]);
  if (first === undefined || last === undefined) return [[], [], await before];
  return Promise.all([
    metricOver(
      ask,
      { from: first.from, to: last.to },
      buckets.map((b) => b.from),
    ),
    metricOver(
      ask,
      { from: first.earlierFrom, to: last.earlierTo },
      buckets.map((b) => b.earlierFrom),
    ),
    before,
  ]);
};

// The account's first usage row, before which a week-earlier figure means nothing.
const firstUsage = async (bounds: Bounds): Promise<Date | null> => {
  const [row] = await sequelize.query<{ at: Date | null }>(
    `SELECT min(u."createdAt") AS "at" FROM "usage" u WHERE u."accountId" = $1::bigint`,
    { bind: [bounds.accountId], type: QueryTypes.SELECT },
  );
  return row?.at ?? null;
};

// The chart's buckets with their parts and week-earlier figures.
const bucketList = (
  buckets: Array<BucketSql>,
  now: Spread,
  weekAgo: Spread,
  firstAt: Date | null,
): Array<TrendBucket> =>
  buckets.map((bucket, i) => {
    const parts = now.perBucket[i] ?? new Map<string, number>();
    const named: Record<string, number> = {};
    for (const [key, value] of parts) if (key !== '' && value > 0) named[key] = value;
    const hasEarlier = firstAt !== null && bucket.earlierFrom.getTime() >= firstAt.getTime();
    return {
      from: bucket.from.toISOString(),
      to: bucket.to.toISOString(),
      value: sumOf(parts),
      parts: named,
      noAgent: parts.get('') ?? 0,
      weekEarlier: hasEarlier ? sumOf(weekAgo.perBucket[i] ?? new Map<string, number>()) : null,
    };
  });

// The tiles past the total: the busiest bucket and the week over week change.
const bucketTiles = (
  list: Array<TrendBucket>,
): Pick<UsageTrends['tiles'], 'busiest' | 'weekOverWeek'> => {
  let busiest: TrendBucket | null = null;
  let compared = 0;
  let earlier = 0;
  for (const bucket of list) {
    if (bucket.value > (busiest?.value ?? 0)) busiest = bucket;
    if (bucket.weekEarlier === null) continue;
    compared += bucket.value;
    earlier += bucket.weekEarlier;
  }
  return {
    busiest: busiest === null ? null : { from: busiest.from, to: busiest.to, value: busiest.value },
    weekOverWeek: earlier === 0 ? null : (compared - earlier) / earlier,
  };
};

// Every key with some of the metric in the range or in the range before, most in the range first.
const rowsOf = (
  totals: Map<string, number>,
  prior: Map<string, number> | null,
  names: Map<string, string>,
): Array<TrendRow> => {
  const total = sumOf(totals);
  const keys = new Set<string>();
  for (const [key, value] of [...totals, ...(prior ?? [])]) {
    if (key !== '' && value > 0) keys.add(key);
  }
  return [...keys]
    .map((key) => {
      const value = totals.get(key) ?? 0;
      const previous = prior === null ? null : (prior.get(key) ?? 0);
      return {
        key,
        name: names.get(key) ?? key,
        value,
        previous,
        change: previous === null || previous === 0 ? null : (value - previous) / previous,
        share: total === 0 ? null : value / total,
      };
    })
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
};

/** The Trends tab over the range, for one metric split by agent or by model. */
export const usageTrends = async (
  userId: number,
  bounds: Bounds,
  metric: TrendMetric,
  split: TrendSplit,
): Promise<UsageTrends> => {
  const ask: Ask = { userId, bounds, metric, split };
  const [buckets, firstAt] = await Promise.all([bucketsOf(bounds), firstUsage(bounds)]);
  const [current, earlier, before] = await readings(ask, buckets);
  const scale = scaleOf(metric);
  const now = spreadOver(current, buckets.length, scale);
  const priorSpread = before === null ? null : spreadOver(before, 1, scale);
  const prior = priorSpread?.perBucket[0] ?? null;
  const totals = new Map<string, number>();
  for (const parts of now.perBucket) {
    for (const [key, value] of parts) totals.set(key, (totals.get(key) ?? 0) + value);
  }
  const total = sumOf(totals);
  const list = bucketList(buckets, now, spreadOver(earlier, buckets.length, scale), firstAt);
  return {
    metric,
    split,
    range: rangeOf(bounds),
    size: bounds.bucket.size,
    buckets: list,
    tiles: {
      total: { value: total, previous: prior === null ? null : sumOf(prior) },
      perBucket: list.length === 0 ? 0 : total / list.length,
      ...bucketTiles(list),
    },
    rows: rowsOf(totals, prior, new Map([...(priorSpread?.names ?? []), ...now.names])),
    noAgent:
      split === 'agent'
        ? { value: totals.get('') ?? 0, previous: prior === null ? null : (prior.get('') ?? 0) }
        : null,
  };
};
