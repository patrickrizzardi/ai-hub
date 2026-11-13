/*
 * The weekly plan-limit window an instant falls in, from the reset a report gave. One rule for the
 * server's figures (server/modules/usageStats/range.ts) and the Usage page's own week arithmetic
 * (client/src/features/usage/logic/quality.ts), so they never put a moment in different weeks.
 */

const WEEK_MS = 7 * 24 * 3_600_000;

/**
 * Where the weekly window holding `now` starts, in epoch milliseconds. A reset's window is
 * [reset - 7 days, reset); a reset already past (or one more than a week ahead) moves it by whole
 * weeks until it holds `now`. With no reset, the last 7 days.
 */
export const weeklyWindowStartMs = (resetsAt: number | null, now: number): number => {
  if (resetsAt === null) {
    return now - WEEK_MS;
  }
  const start = resetsAt - WEEK_MS;
  return start + Math.floor((now - start) / WEEK_MS) * WEEK_MS;
};
