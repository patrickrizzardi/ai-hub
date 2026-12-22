import { sessionChanged } from './holdWake';
import { running } from './turnRegistry';

const holds = new Map<string, number>();

const busySince = new Map<string, number>();

type SettleListener = (sessionId: string, busyMs: number) => void | Promise<void>;

const settling = new Set<Promise<void>>();

const settleListeners = new Set<SettleListener>();

export const onSettled = (listener: SettleListener): void => {
  settleListeners.add(listener);
};

export const settlingNow = (): Array<Promise<void>> => [...settling];

export const isBusy = (sessionId: string): boolean =>
  running.has(sessionId) || holds.has(sessionId);

export const busyFor = (sessionId: string): number | null => {
  const since = busySince.get(sessionId);
  return since === undefined ? null : Date.now() - since;
};

export const markBusy = (sessionId: string): void => {
  if (!busySince.has(sessionId)) busySince.set(sessionId, Date.now());
};

export const settleIfIdle = (sessionId: string): void => {
  if (isBusy(sessionId)) return;
  const since = busySince.get(sessionId);
  busySince.delete(sessionId);
  const busyMs = since === undefined ? 0 : Date.now() - since;
  for (const listener of settleListeners) {
    const listening: Promise<void> = (async () => listener(sessionId, busyMs))()
      .catch((error: unknown) => console.error('A settle listener failed', error))
      .finally(() => settling.delete(listening));
    settling.add(listening);
  }
  sessionChanged(sessionId);
};

export const holdSession = (sessionId: string): (() => void) => {
  holds.set(sessionId, (holds.get(sessionId) ?? 0) + 1);
  markBusy(sessionId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(sessionId) ?? 1) - 1;
    if (left === 0) holds.delete(sessionId);
    else holds.set(sessionId, left);
    settleIfIdle(sessionId);
  };
};
