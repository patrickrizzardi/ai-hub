export interface WakeEvent {
  projectId: number;
  headSha?: string | undefined;
  runId?: number | undefined;
}

export interface Interest {
  projectId: number;
  headSha?: string | undefined;
  runId?: number | undefined;
}

interface Waiter {
  interest: Interest;
  wake: () => void;
}

const waiters = new Set<Waiter>();

const interested = ({ interest }: Waiter, event: WakeEvent): boolean =>
  interest.projectId === event.projectId &&
  (event.headSha === undefined ||
    interest.headSha === undefined ||
    interest.headSha === event.headSha) &&
  (event.runId === undefined || interest.runId === undefined || interest.runId === event.runId);

// An event with no head or run wakes every waiter of the project; one that names a head or run
// wakes the waiters that wait on it or on nothing in particular.
export const wakeGithubWaiters = (event: WakeEvent): void => {
  for (const waiter of [...waiters]) {
    if (interested(waiter, event)) waiter.wake();
  }
};

const COALESCE_MS = 1_500;

/*
 * Resolves when a delivery the waiter is interested in has been seen (after COALESCE_MS, so a burst
 * of check deliveries is one wake), after `timeoutMs`, or when `signal` aborts. A delivery that
 * arrived while the caller was not waiting (reading GitHub) is not lost: it wakes the next wait at
 * once.
 */
export const createGithubWaiter = (interest: Interest): {
  next: (timeoutMs: number, signal: AbortSignal) => Promise<void>;
  stop: () => void;
} => {
  let missed = false;
  let current: (() => void) | null = null;
  const waiter: Waiter = {
    interest,
    wake: () => {
      if (current === null) missed = true;
      else current();
    },
  };
  waiters.add(waiter);
  return {
    next: async (timeoutMs, signal) => {
      if (signal.aborted) return;
      const wakeAfterCoalesce = async (): Promise<void> => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, COALESCE_MS).unref();
        });
      };
      if (missed) {
        missed = false;
        await wakeAfterCoalesce();
        return;
      }
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          current = null;
          resolve();
        };
        const timer = setTimeout(finish, timeoutMs);
        timer.unref();
        signal.addEventListener('abort', finish, { once: true });
        current = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          current = null;
          setTimeout(resolve, COALESCE_MS).unref();
        };
      });
    },
    stop: () => {
      waiters.delete(waiter);
    },
  };
};
