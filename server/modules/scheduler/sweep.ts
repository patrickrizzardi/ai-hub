import { fireDueJobs } from './due';
import { settleRuns } from './settle';
import { startWaitingRuns } from './start';

/*
 * The scheduler's timer, the same shape as the trigger sweep (board/triggers.ts): a setTimeout
 * chain of SWEEP_INTERVAL_MS whose state lives in the database rows, so a restart loses nothing.
 * One pass fires the due jobs (due.ts), gives the waiting runs a place (start.ts) and settles the
 * runs whose tree has gone quiet (settle.ts), in that order, so a job due now starts in the same
 * pass. Every step never throws, so the chain always goes on.
 */

export const SWEEP_INTERVAL_MS = 30_000;

export const runScheduleSweep = async (now: Date = new Date()): Promise<void> => {
  await fireDueJobs(now);
  await startWaitingRuns(now);
  await settleRuns(now);
};

// Starts the sweep and returns a function that stops it.
export const startScheduleSweep = (): (() => void) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pass = async (): Promise<void> => {
    await runScheduleSweep();
    if (!stopped) schedule();
  };
  const schedule = (): void => {
    // unref: a pending wait must not keep the process alive past a shutdown
    timer = setTimeout(() => void pass(), SWEEP_INTERVAL_MS);
    timer.unref();
  };
  schedule();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
};
