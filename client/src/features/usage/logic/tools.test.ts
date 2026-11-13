import type { UsageTestProject, UsageTools } from '@shared/validation/UsageTools';
import { expect, test } from 'bun:test';

import { sortTableRows } from './tableColumns';
import { isSlowProject, NO_PROJECT_KEY, NO_PROJECT_NAME, testColumns, testRows } from './tools';

const project = (over: Partial<UsageTestProject>): UsageTestProject => ({
  projectId: 1,
  name: 'ai-hub',
  runs: 3,
  totalMs: 90_000,
  ms: { avg: 30_000, median: 25_000, p95: 50_000 },
  slowestMs: 50_000,
  failureRate: 0,
  share: 0.5,
  perBucket: [],
  commands: [],
  slowest: [],
  ...over,
});

// Bug: a project whose 95th percentile run is exactly a minute is called slow, or one a millisecond
// over is not; the Slow chip then disagrees with the mockup's "over a minute". Tier: High (a
// threshold rule).
test.each<[number, boolean]>([
  [0, false],
  [59_999, false],
  [60_000, false],
  [60_001, true],
  [600_000, true],
])('a project with a 95th percentile run of %i ms is slow: %s', (p95, slow) => {
  expect(isSlowProject({ ms: { avg: 0, median: 0, p95 } })).toBe(slow);
});

// Bug: tests of sessions in no project vanish or share a key with a project, and two projects of
// one name collapse into one row. Tier: High (row identity decides which row opens).
test('test rows keep projects apart by id and name the sessions in no project', () => {
  const data = {
    tests: [
      project({ projectId: 1, name: 'api' }),
      project({ projectId: 2, name: 'api' }),
      project({ projectId: null, name: null }),
    ],
  } as UsageTools;
  const rows = testRows(data);
  expect(rows.map((row) => row.key)).toEqual(['1', '2', NO_PROJECT_KEY]);
  expect(rows.map((row) => row.name)).toEqual(['api', 'api', NO_PROJECT_NAME]);
});

// Bug: the tests table sorts by the wrong figure (the average for the median), or a project with no
// share of tool time sorts first. Tier: High (sort contract of the table's columns).
test('the tests table sorts by the median run and puts a project with no share last', () => {
  const rows = testRows({
    tests: [
      project({ projectId: 1, name: 'slow-median', ms: { avg: 1, median: 9_000, p95: 9_000 } }),
      project({
        projectId: 2,
        name: 'fast-median',
        ms: { avg: 99_000, median: 1_000, p95: 9_000 },
      }),
      project({
        projectId: 3,
        name: 'no-share',
        share: null,
        ms: { avg: 5_000, median: 5_000, p95: 5_000 },
      }),
    ],
  } as UsageTools);
  const columns = testColumns(() => null, 'day');
  expect(
    sortTableRows(rows, columns, { key: 'tt_median', direction: 'desc' }).map((row) => row.name),
  ).toEqual(['slow-median', 'no-share', 'fast-median']);
  expect(
    sortTableRows(rows, columns, { key: 'share', direction: 'asc' }).map((row) => row.name),
  ).toEqual(['slow-median', 'fast-median', 'no-share']);
});
