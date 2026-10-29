import { embedMissing } from './ruleEmbeddings';
import { measureMissing } from './tokenCounts';

/*
 * Keeps every token count, and every RELEVANCE rule's vectors, filled in without anything having to
 * ask. Counts are derived data: a row is saved with null counts (and the database nulls them again
 * whenever the text changes), and this worker measures whatever is null. Nothing that writes a
 * rule, runbook or agent has to know counts exist, and a row written any other way (a script, SQL,
 * a future import) is picked up too. A rule's vectors (migration 20) are derived the same way and
 * made in the same pass, after the counts, one rule at a time (library/ruleEmbeddings.ts); embedding
 * blocks the event loop while it runs, which is why it is here and not in a request. Nothing is
 * pushed to a client when a count or a vector lands.
 *
 * It polls rather than listening for changes: one pass is a few cheap queries on small tables, and
 * a saved row is measured within a few seconds, about as long as measuring itself takes. A
 * Postgres LISTEN/NOTIFY wake-up would cut the wait to zero and costs a dedicated connection and
 * reconnect handling, so it is the upgrade if the wait ever matters.
 *
 * One timer chain, never two passes at once. A row that fails to measure rests, alone, for twice
 * as long as its last rest (from 4 seconds up to a minute), so one unmeasurable row neither loops
 * nor slows the healthy ones; a count and a rule's vectors rest under their own names. A database
 * error backs the whole pass off the same way.
 */

const POLL_INTERVAL_MS = 2_000;
const MAX_WAIT_MS = 60_000;

// Starts the worker and returns a function that stops it.
export const startCountWorker = (): (() => void) => {
  let stopped = false;
  let wait = POLL_INTERVAL_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // rows resting after a failure: when they may be tried again, and how long the last rest was
  const resting = new Map<string, { until: number; rest: number }>();

  const pass = async (): Promise<void> => {
    try {
      const now = Date.now();
      const skip = new Set<string>();
      for (const [row, { until }] of resting) if (until > now) skip.add(row);

      const { failed: notMeasured } = await measureMissing(skip);
      const { failed: notEmbedded } = await embedMissing(skip);
      const failed = [...notMeasured, ...notEmbedded];
      for (const row of failed) {
        const rest = Math.min((resting.get(row)?.rest ?? POLL_INTERVAL_MS) * 2, MAX_WAIT_MS);
        resting.set(row, { until: Date.now() + rest, rest });
      }
      // a row whose rest is over and that did not fail again was measured: forget it
      for (const [row, { until }] of resting) {
        if (until <= Date.now() && !failed.includes(row)) resting.delete(row);
      }
      wait = POLL_INTERVAL_MS;
    } catch (error) {
      console.error('Count worker pass failed', error);
      wait = Math.min(wait * 2, MAX_WAIT_MS);
    }
    if (!stopped) schedule();
  };

  const schedule = (): void => {
    // unref: a pending wait must not keep the process alive past a shutdown
    timer = setTimeout(() => void pass(), wait);
    timer.unref();
  };

  schedule();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
};
