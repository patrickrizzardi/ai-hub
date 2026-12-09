import { describe, expect, test } from 'bun:test';
import { budgetWarning, estimateIdleWall, SUITE_WALL_BUDGET_SECONDS } from './suiteBudget';
import { SUITE_MAX_WORKERS, workersForCores } from './suiteSettings';

describe('the suite time budget', () => {
  test('Low: a loaded box inflating the measured time, or a probe below 1 stretching it: each interval is divided by its own slowdown, never below 1', () => {
    const estimate = estimateIdleWall([
      { elapsedMs: 10_000, slowdown: 2 },
      { elapsedMs: 10_000, slowdown: 1 },
      { elapsedMs: 10_000, slowdown: 0.5 },
    ]);
    expect(estimate).toEqual({ seconds: 25, unmeasuredSeconds: 0 });
  });

  test('Low: a failed probe reading (none, zero, negative, NaN) printing a made-up idle time: unreadable samples count as unloaded up to half the run, past that the estimate is unavailable', () => {
    expect(
      estimateIdleWall([
        { elapsedMs: 10_000, slowdown: 2 },
        { elapsedMs: 10_000, slowdown: 0 },
      ]),
    ).toEqual({ seconds: 15, unmeasuredSeconds: 10 });
    for (const unreadable of [undefined, 0, -3, Number.NaN]) {
      expect(
        estimateIdleWall([
          { elapsedMs: 10_000, slowdown: 2 },
          { elapsedMs: 20_000, slowdown: unreadable },
        ]),
      ).toHaveProperty('unavailable');
    }
    expect(estimateIdleWall([])).toHaveProperty('unavailable');
  });

  test('Low: an over-budget run passing silently, an at-limit run warning, or a warning that leaves out a fix or a patch that does not count', () => {
    expect(budgetWarning(SUITE_WALL_BUDGET_SECONDS)).toBeUndefined();
    const over = budgetWarning(SUITE_WALL_BUDGET_SECONDS + 1) ?? '';
    expect(over).toContain('root cause');
    expect(over).toContain('speed up slow tests');
    expect(over).toContain('parallelize serial tests');
    expect(over).toContain('remove tests that should not exist');
    expect(over).toContain('raising the budget or the timeout');
    expect(over).toContain('skipping or excluding tests');
    expect(over).toContain('sharding the suite to hide the total');
  });

  test.each([
    [1, 1],
    [3, 3],
    [SUITE_MAX_WORKERS, SUITE_MAX_WORKERS],
    [64, SUITE_MAX_WORKERS],
    [0, 1],
  ])(
    'Low: more workers than the cores the process can use skewing the estimate: %i cores start %i workers',
    (usableCores, expectedWorkers) => {
      expect(workersForCores(usableCores)).toBe(expectedWorkers);
    },
  );
});
