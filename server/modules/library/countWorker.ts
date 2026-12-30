import { onTableWritten } from '../../database/tableWrites';
import { oneAtATime } from '../eventWork';
import { measureMissing } from './tokenCounts';

const FIRST_REST_MS = 2_000;
const MAX_WAIT_MS = 60_000;
const COUNT_TABLES = ['rules', 'runbooks', 'agents', 'notes'];

export const startCountWorker = (): (() => void) => {
  const worker = { stopped: false };
  const hasStopped = (): boolean => worker.stopped;
  let backoffMs = FIRST_REST_MS;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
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
