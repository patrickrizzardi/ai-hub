import type { WeekReport } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { spreadLabels, weeklyChart } from './weekly';

const weekly = {
  current: [
    { hour: 0, tokens: 0 },
    { hour: 42, tokens: 10_000_000 },
  ],
  previous: [
    { hour: 0, tokens: 0 },
    { hour: 168, tokens: 60_000_000 },
  ],
};

// 1M tokens per 1%
const reported: WeekReport = {
  percent: 10,
  tokens: 10_000_000,
  resetsAt: '2026-11-12T00:00:00.000Z',
  measuredAt: '2026-11-11T00:00:00.000Z',
};

// Bug: the chart draws tokens as percent without dividing by the estimate, ignores the server's
// projection, or cuts off a week that ran past the limit (the axis must reach the highest of the
// data and the limit). Tier: High (the chart's conversion).
test('a chart with a week report is tokens over its tokens per 1%, against a limit of 100', () => {
  const chart = weeklyChart(weekly, reported, 125);
  expect(chart.unit).toBe('percent');
  expect(chart.current).toEqual([
    [0, 0],
    [42, 10],
  ]);
  expect(chart.now).toEqual([42, 10]);
  expect(chart.lastWeek).toBe(60);
  expect(chart.pace).toBe(125);
  expect(chart.limit).toBe(100);
  expect(chart.top).toBeGreaterThanOrEqual(Math.max(100, 125, 60, 10));
});

// Bug: a chart with no week report shows a percent it cannot know, or a limit line, or a projection
// that is not the straight line through this week's own tokens; a report of 0% divides every point
// by nothing. Tier: High (the chart's conversion).
test.each<[WeekReport | null]>([[{ ...reported, percent: 0 }], [null]])(
  'without tokens per 1% (%p) the chart stays in tokens with no limit',
  (week) => {
    const chart = weeklyChart(weekly, week, 40);
    expect(chart.unit).toBe('tokens');
    expect(chart.limit).toBeNull();
    expect(chart.now).toEqual([42, 10_000_000]);
    expect(chart.pace).toBe(40_000_000);
    expect(chart.lastWeek).toBe(60_000_000);
  },
);

// Bug: two right-edge labels close together are drawn over each other. Tier: Low (chart layout,
// how the page looks).
test('labels closer than the gap are pushed apart, top down', () => {
  const placed = spreadLabels(
    [
      { key: 'limit', value: 100 },
      { key: 'pace', value: 95 },
      { key: 'last', value: 40 },
    ],
    13,
  );
  expect(Object.fromEntries(placed)).toEqual({ limit: 100, pace: 87, last: 40 });
});
