import { DoorVerdictError } from './errors';
import { computeDoorVerdict } from './doorVerdict';

/*
 * One recompute of a pull request's verdict that nobody is waiting on an answer for (the sweep's),
 * as a value: a failure is returned, never thrown. Asks for the same pull request while it is being
 * computed run it once more when this one ends, however many asked: a request that arrives mid-way
 * may have been made for a head or a label the running read already passed, so it cannot ride on
 * that read, and a second parallel read of the same pull request would only spend GitHub requests
 * on the same answer. Every caller waits for the last of them and gets its result.
 */

export type RefreshResult = { ok: true } | { ok: false; error: Error };

interface Running {
  again: boolean;
  done: Promise<RefreshResult>;
}

const running = new Map<string, Running>();

// Whether an ask arrived since the last look; looking clears it.
const askedMeanwhile = (entry: Running): boolean => {
  const asked = entry.again;
  entry.again = false;
  return asked;
};

const computeOnce = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<RefreshResult> => {
  try {
    await computeDoorVerdict(userId, projectId, prNumber);
    return { ok: true };
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    // a head that moved mid-read is expected: the next sweep reads the new head
    if (!(failure instanceof DoorVerdictError)) {
      console.error(
        `Computing the verdict of pull request ${prNumber} of project ${projectId} failed`,
        failure,
      );
    }
    return { ok: false, error: failure };
  }
};

export const refreshVerdict = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<RefreshResult> => {
  const key = `${projectId}:${prNumber}`;
  const held = running.get(key);
  if (held !== undefined) {
    held.again = true;
    return held.done;
  }
  const entry: Running = { again: false, done: Promise.resolve({ ok: true }) };
  entry.done = (async (): Promise<RefreshResult> => {
    try {
      let result = await computeOnce(userId, projectId, prNumber);
      while (askedMeanwhile(entry)) {
        result = await computeOnce(userId, projectId, prNumber);
      }
      return result;
    } finally {
      running.delete(key);
    }
  })();
  running.set(key, entry);
  return entry.done;
};
