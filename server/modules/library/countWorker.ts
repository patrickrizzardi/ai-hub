import { onTableWritten } from '../../database/tableWrites';
import { oneAtATime } from '../eventWork';
import { measureMissing } from './tokenCounts';

/*
 * Keeps every token count (rules, runbooks, agents and notes) filled in without anything having to
 * ask. Counts are derived data: a row is saved with null counts (and the database nulls them again
 * whenever the text changes), and this worker measures whatever is null. Nothing that writes a rule,
 * runbook or agent has to know counts exist. When a count lands the row is pushed to its owner
 * (tokenCounts.ts, rowUpdated.ts).
 *
 * It runs on the write itself: any committed write to one of the four tables (database/tableWrites.ts
 * onTableWritten, which sees every query of this process, raw SQL included) starts a pass, and so
 * does the hub's start, for rows a past run left null. A write during a pass makes one more pass
 * after it, never two at once. The worker's own count writes are writes too: each ends in one more
 * pass that finds nothing.
 *
 * A timer exists only for a retry. A row that fails to measure rests, alone, for twice as long as its
 * last rest (from 4 seconds up to a minute), so one unmeasurable row neither loops nor slows the
 * healthy ones; a database error backs the whole pass off the same way. The pass after the rest is
 * what retries them.
 */

const FIRST_REST_MS = 2_000;
const MAX_WAIT_MS = 60_000;
const COUNT_TABLES = ['rules', 'runbooks', 'agents', 'notes'];

// Starts the worker and returns a function that stops it.
export const startCountWorker = (): (() => void) => {
  const worker = { stopped: false };
  const hasStopped = (): boolean => worker.stopped;
  let backoffMs = FIRST_REST_MS;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  // rows resting after a failure: when they may be tried again, and how long the last rest was
  const resting = new Map<string, { until: number; rest: number }>();

  const requestPass = oneAtATime<'counts'>(async (): Promise<void> => {
    if (worker.stopped) return;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    let retryInMs: number | null = null;
    try {
      const now = Date.now();
      const skip = new Set<string>();
      for (const [row, { until }] of resting) if (until > now) skip.add(row);

      const { failed } = await measureMissing(skip);
      for (const row of failed) {
        const rest = Math.min((resting.get(row)?.rest ?? FIRST_REST_MS) * 2, MAX_WAIT_MS);
        resting.set(row, { until: Date.now() + rest, rest });
      }
      // a row whose rest is over and that did not fail again was measured: forget it
      for (const [row, { until }] of resting) {
        if (until <= Date.now() && !failed.includes(row)) resting.delete(row);
      }
      backoffMs = FIRST_REST_MS;
      const restEnds = [...resting.values()].map(({ until }) => until);
      if (restEnds.length > 0) retryInMs = Math.max(Math.min(...restEnds) - Date.now(), 0);
    } catch (error) {
      console.error('Count worker pass failed', error);
      backoffMs = Math.min(backoffMs * 2, MAX_WAIT_MS);
      retryInMs = backoffMs;
    }
    if (retryInMs !== null && !hasStopped()) {
      retryTimer = setTimeout(() => void requestPass('counts'), retryInMs);
      retryTimer.unref();
    }
  });

  const request = (): void => {
    requestPass('counts').catch(() => undefined);
  };
  const stopListening = onTableWritten(COUNT_TABLES, request);
  request();
  return () => {
    worker.stopped = true;
    stopListening();
    if (retryTimer !== null) clearTimeout(retryTimer);
  };
};
