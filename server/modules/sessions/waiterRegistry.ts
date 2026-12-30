import { timeOrAbort } from './timeOrAbort';
import { markSessionWaiting } from './sessions';

interface WaitOptions {
  userId: number;
  sessionId: string;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}

export interface WaiterRegistry<Id> {
  wait: (id: Id, options: WaitOptions) => Promise<void>;
  wake: (id: Id) => boolean;
}

export const waiterRegistry = <Id extends string | number>(): WaiterRegistry<Id> => {
  const wakers = new Map<Id, () => void>();

  const wait: WaiterRegistry<Id>['wait'] = async (id, { userId, sessionId, timeoutMs, signal }) => {
    const woken = new AbortController();
    wakers.set(id, () => {
      woken.abort();
    });
    try {
      const resume = markSessionWaiting(userId, sessionId, 'owner');
      try {
        await timeOrAbort(timeoutMs, woken.signal, signal);
      } finally {
        resume();
      }
    } finally {
      wakers.delete(id);
    }
  };

  const wake = (id: Id): boolean => {
    const waker = wakers.get(id);
    if (waker === undefined) return false;
    waker();
    return true;
  };

  return { wait, wake };
};
