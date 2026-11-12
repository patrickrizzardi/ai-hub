import type { TokensPerPercent } from '@shared/validation/PlanLimits';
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

const calibrated: TokensPerPercent = {
  state: 'calibrated',
  tokensPer1: 1_000_000,
  spread: null,
  reports: 5,
  needed: 5,
};

// Bug: the chart draws tokens as percent without dividing by the estimate, ignores the server's
// projection, or cuts off a week that ran past the limit (the axis must reach the highest of the
// data and the limit). Tier: High (the chart's conversion).
test('a calibrated chart is tokens over the estimate, against a limit of 100', () => {
  const chart = weeklyChart(weekly, calibrated, 125);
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

// Bug: a learning chart shows a percent it cannot know, or a limit line, or a projection that is
// not the straight line through this week's own tokens; a calibrated estimate of zero tokens per 1%
// divides every point by nothing. Tier: High (the chart's conversion).
test.each<[TokensPerPercent | null]>([
  [{ state: 'learning', tokensPer1: null, spread: null, reports: 2, needed: 5 }],
  [{ state: 'calibrated', tokensPer1: 0, spread: 0, reports: 5, needed: 5 }],
  [null],
])('without an estimate (%p) the chart stays in tokens with no limit', (per) => {
  const chart = weeklyChart(weekly, per, 40);
  expect(chart.unit).toBe('tokens');
  expect(chart.limit).toBeNull();
  expect(chart.now).toEqual([42, 10_000_000]);
  expect(chart.pace).toBe(40_000_000);
  expect(chart.lastWeek).toBe(60_000_000);
});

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
