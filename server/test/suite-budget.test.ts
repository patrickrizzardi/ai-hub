import { describe, expect, test } from 'bun:test';
import { budgetWarning, idleWallSeconds, SUITE_WALL_BUDGET_SECONDS } from './suiteBudget';
import { SUITE_BOX_CORES, SUITE_WORKERS } from './suiteSettings';

describe('the suite time budget', () => {
  // Medium. Bug caught: a loaded box inflating the measured time so the check fails at random, or
  // a probe below 1 stretching it.
  test('the idle-box time divides each interval by the load slowdown of that interval, never below 1', () => {
    const seconds = idleWallSeconds([
      { elapsedMs: 10_000, slowdown: 2 },
      { elapsedMs: 10_000, slowdown: 1 },
      { elapsedMs: 10_000, slowdown: 0.5 },
    ]);
    expect(seconds).toBeCloseTo(25, 6);
  });

  // Medium. Bug caught: the check passing an over-budget run, failing one at the limit, or a
  // message that lets the agent patch around it.
  test('a run estimated over the budget warns with the root-cause message, and the workers stay within the box cores', () => {
    expect(budgetWarning(SUITE_WALL_BUDGET_SECONDS)).toBeUndefined();
    const over = budgetWarning(SUITE_WALL_BUDGET_SECONDS + 1) ?? '';
    expect(over).toContain('root cause');
    expect(over).toContain('speed up slow tests');
    expect(over).toContain('parallelize serial tests');
    expect(over).toContain('remove tests that should not exist');
    expect(over).toContain('raising the budget or the timeout');
    expect(over).toContain('skipping or excluding tests');
    expect(over).toContain('sharding the suite to hide the total');
    expect(SUITE_WORKERS).toBeLessThanOrEqual(SUITE_BOX_CORES);
  });
});
