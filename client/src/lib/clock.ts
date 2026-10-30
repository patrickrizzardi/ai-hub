import { useSyncExternalStore } from 'react';

/*
 * One shared one-second tick for every elapsed-time readout on a page, so a tree of thirty agents
 * runs one timer, not thirty. The timer exists only while something is subscribed.
 */

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined = undefined;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), 1_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
};

// whole seconds, so the snapshot is stable between ticks as useSyncExternalStore requires
const snapshot = (): number => Math.floor(Date.now() / 1_000) * 1_000;

/** The current time in ms, to the second, re-read every second while the component is mounted. */
export const useNow = (): number => useSyncExternalStore(subscribe, snapshot);
