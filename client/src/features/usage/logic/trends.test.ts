import type { TrendBucket, UsageTrends } from '@shared/validation/UsageTabs';
import { expect, test } from 'bun:test';

import { sparkLabel } from './buckets';
import { dayRows, trendColumns, trendSeries, trendTableRows } from './trends';

const bucket = (day: number, over: Partial<TrendBucket>): TrendBucket => ({
  from: `2026-11-${String(day).padStart(2, '0')}T00:00:00.000Z`,
  to: `2026-11-${String(day + 1).padStart(2, '0')}T00:00:00.000Z`,
  value: 0,
  parts: {},
  noAgent: 0,
  weekEarlier: null,
  ...over,
});

const trends = (over: Partial<UsageTrends> = {}): UsageTrends => ({
  metric: 'tokens',
  split: 'agent',
  range: {
    name: 'week',
    from: '2026-11-09T00:00:00.000Z',
    to: '2026-11-11T12:00:00.000Z',
    previous: null,
  },
  size: 'day',
  buckets: [
    bucket(9, {
      value: 1_500_000,
      parts: { '1': 1_000_000, '2': 400_000 },
      noAgent: 100_000,
      weekEarlier: 2_000_000,
    }),
    bucket(10, { value: 0, weekEarlier: null }),
  ],
  tiles: {
    total: { value: 1_500_000, previous: 1_000_000 },
    perBucket: 750_000,
    busiest: null,
    weekOverWeek: null,
  },
  rows: [
    { key: '1', name: 'executor', value: 1_000_000, previous: 500_000, change: 1, share: 0.667 },
    { key: '2', name: 'planner', value: 400_000, previous: null, change: null, share: 0.267 },
    { key: '3', name: 'recon', value: 0, previous: 500_000, change: -1, share: 0 },
  ],
  noAgent: { value: 100_000, previous: 0 },
  ...over,
});

// Bug: the chart stacks a series that has nothing in the range (a legend entry with no bar), puts
// sessions with no agent in an agent's colour, or lets two agents share one. Tier: High (shaping).
test('the series are the agents or models with some of the metric, then sessions with no agent', () => {
  const series = trendSeries(trends());
  expect(series.map((one) => one.key)).toEqual(['1', '2', 'no-agent']);
  expect(series.at(-1)?.colour).toBe('bg-faint');
  expect(new Set(series.map((one) => one.colour)).size).toBe(3);
  const models = trendSeries(
    trends({
      split: 'model',
      rows: [
        { key: 'opus', name: 'opus', value: 5, previous: null, change: null, share: 1 },
        { key: 'sonnet', name: 'sonnet', value: 3, previous: null, change: null, share: 1 },
      ],
      noAgent: null,
    }),
  );
  expect(models.map((one) => [one.key, one.colour])).toEqual([
    ['opus', 'bg-acc'],
    ['sonnet', 'bg-ok'],
  ]);
});

// Bug: a column's stack does not add up to its bucket (a part of sessions with no agent lost), the
// week-earlier tick is dropped where there is none or shown as 0, or the tooltip names the wrong
// bucket in the user's zone. Tier: High (shaping).
test('a column stacks the parts, carries the week-earlier tick and says what it holds', () => {
  const data = trends();
  const columns = trendColumns(data, trendSeries(data), 'UTC');
  expect(columns[0]?.parts.map((part) => part.value)).toEqual([1_000_000, 400_000, 100_000]);
  expect(columns[0]?.tick).toBe(2_000_000);
  expect(columns[0]?.tip).toBe(
    'Mon 9 Nov: 1.50M, a week earlier 2.00M (executor 1.00M, planner 400k, No agent 100k)',
  );
  expect(columns[0]?.axis).toBe('Mo 9');
  expect(columns[1]?.tick).toBeNull();
  expect(columns[1]?.tip).toBe('Tue 10 Nov: 0');
});

test('on Today a column is an hour', () => {
  const hour = {
    ...bucket(9, { value: 5, parts: { '1': 5 } }),
    from: '2026-11-09T14:00:00.000Z',
    to: '2026-11-09T15:00:00.000Z',
  };
  const data = trends({ size: 'hour', buckets: [hour], noAgent: null });
  const [column] = trendColumns(data, trendSeries(data), 'UTC');
  expect(column?.axis).toBe('14');
  expect(column?.tip).toBe('14:00: 5');
});

// Bug: the table's rows do not add up to the total tile (sessions with no agent missing), an empty
// "No agent" row clutters every account, a share is taken of the wrong whole, or a change over a
// previous of 0 shows as infinite. Tier: High (row shaping).
test('the table adds sessions with no agent as a row when they have some, and gives each row its buckets', () => {
  const rows = trendTableRows(trends());
  expect(rows.map((row) => row.key)).toEqual(['1', '2', '3', 'no-agent']);
  expect(rows[0]?.series).toEqual([1_000_000, 0]);
  const none = rows.at(-1);
  expect(none).toMatchObject({
    name: 'No agent',
    value: 100_000,
    change: null,
    series: [100_000, 0],
  });
  expect(none?.share).toBeCloseTo(100_000 / 1_500_000);
  expect(
    trendTableRows(trends({ noAgent: { value: 0, previous: 0 } })).map((row) => row.key),
  ).toEqual(['1', '2', '3']);
  expect(trendTableRows(trends({ noAgent: null })).map((row) => row.key)).toEqual(['1', '2', '3']);
  expect(trendTableRows(trends({ noAgent: { value: 50, previous: 100 } })).at(-1)?.change).toBe(
    -0.5,
  );
});

// Bug: the day table reports a change against a week earlier of 0 (a division by zero) or against
// no week earlier at all. Tier: High (derived figure).
test('a day’s change is against the same day a week earlier, and absent without one', () => {
  const data = trends();
  const rows = dayRows(data, trendSeries(data), 'UTC');
  expect(rows[0]).toMatchObject({
    name: 'Mon 9 Nov',
    value: 1_500_000,
    weekEarlier: 2_000_000,
    change: -0.25,
  });
  expect(rows[0]?.parts).toEqual({ '1': 1_000_000, '2': 400_000, 'no-agent': 100_000 });
  const zero = dayRows(trends({ buckets: [bucket(9, { value: 3, weekEarlier: 0 })] }), [], 'UTC');
  expect(zero[0]?.change).toBeNull();
  expect(rows[1]?.change).toBeNull();
});

test('a small chart’s tooltip lists each bucket, or for a long range only the most', () => {
  const show = (value: number): string => String(value);
  expect(sparkLabel(['Mon', 'Tue'], [1, 0], show, 'day')).toBe('Mon 1, Tue 0');
  const long = Array.from({ length: 40 }, (_, index) => index);
  expect(sparkLabel([], long, show, 'day')).toBe('40 days, the most 39');
});
