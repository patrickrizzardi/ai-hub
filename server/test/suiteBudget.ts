export const SUITE_WALL_BUDGET_SECONDS = 150;
export const CONTENTION_PROBE_INTERVAL_MS = 1000;
export const MIN_MEASURED_SHARE = 0.5;

export interface ContentionSample {
  elapsedMs: number;
  slowdown: number | undefined;
}

export type IdleEstimate = { seconds: number; unmeasuredSeconds: number } | { unavailable: string };

export const estimateIdleWall = (samples: ReadonlyArray<ContentionSample>): IdleEstimate => {
  const totalSeconds = samples.reduce((seconds, { elapsedMs }) => seconds + elapsedMs / 1000, 0);
  if (!(totalSeconds > 0)) return { unavailable: 'the run left no time to measure' };
  let seconds = 0;
  let unmeasuredSeconds = 0;
  for (const { elapsedMs, slowdown } of samples) {
    const intervalSeconds = elapsedMs / 1000;
    if (slowdown === undefined || !Number.isFinite(slowdown) || slowdown <= 0) {
      unmeasuredSeconds += intervalSeconds;
      seconds += intervalSeconds;
    } else {
      seconds += intervalSeconds / Math.max(1, slowdown);
    }
  }
  if (unmeasuredSeconds / totalSeconds > 1 - MIN_MEASURED_SHARE) {
    return {
      unavailable: `the load probe could not measure ${unmeasuredSeconds.toFixed(0)} of ${totalSeconds.toFixed(0)} s`,
    };
  }
  return { seconds, unmeasuredSeconds };
};

export const budgetWarning = (idleSeconds: number): string | undefined => {
  if (idleSeconds <= SUITE_WALL_BUDGET_SECONDS) return undefined;
  return [
    `WARNING: the full suite is estimated at ${idleSeconds.toFixed(0)} s on an idle box, over its budget of ${SUITE_WALL_BUDGET_SECONDS} s.`,
    'Fix the root cause: speed up slow tests (less setup and seeding, no real waits, a database copied from the migrated template), parallelize serial tests, and remove tests that should not exist (those that fail the Testing SOP check "Should this test exist?").',
    'These patches do not count: raising the budget or the timeout, raising the worker count past the box cores, skipping or excluding tests, growing a baseline, disabling this check, or sharding the suite to hide the total.',
  ].join('\n');
};
