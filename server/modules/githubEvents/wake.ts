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

export const wakeGithubWaiters = (event: WakeEvent): void => {
  for (const waiter of [...waiters]) {
    if (interested(waiter, event)) waiter.wake();
  }
};

const COALESCE_MS = 1_500;

export const createGithubWaiter = (
  interest: Interest,
): {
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
        current = (): void => {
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
