export const SUITE_WALL_BUDGET_SECONDS = 150;
export const CONTENTION_PROBE_INTERVAL_MS = 1000;

export interface ContentionSample {
  elapsedMs: number;
  slowdown: number;
}

export const idleWallSeconds = (samples: ReadonlyArray<ContentionSample>): number =>
  samples.reduce(
    (seconds, { elapsedMs, slowdown }) => seconds + elapsedMs / 1000 / Math.max(1, slowdown),
    0,
  );

export const budgetWarning = (idleSeconds: number): string | undefined => {
  if (idleSeconds <= SUITE_WALL_BUDGET_SECONDS) return undefined;
  return [
    `WARNING: the full suite is estimated at ${idleSeconds.toFixed(0)} s on an idle box, over its budget of ${SUITE_WALL_BUDGET_SECONDS} s.`,
    'Fix the root cause: speed up slow tests (less setup and seeding, no real waits, a database copied from the migrated template), parallelize serial tests, and remove tests that should not exist (those that fail the Testing SOP check "Should this test exist?").',
    'These patches do not count: raising the budget or the timeout, raising the worker count past the box cores, skipping or excluding tests, or sharding the suite to hide the total.',
  ].join('\n');
};
