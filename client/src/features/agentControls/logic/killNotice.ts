import { useSyncExternalStore } from 'react';

/*
 * The notice a confirmed Kill leaves behind (frame 4, state 3): "Killed 6 agents · 14 unread messages
 * dropped." The Kill dialog closes at once, so the notice outlives it in a store the bar's host reads.
 * One notice at a time: a newer Kill replaces it. It is shown, not stored: a reload clears it.
 */

export interface KillNotice {
  /** Changes with every Kill, so the host restarts its dismiss timer for a newer one. */
  readonly id: number;
  readonly text: string;
}

const listeners = new Set<() => void>();
let current: KillNotice | null = null;
let nextId = 1;

const publish = (notice: KillNotice | null): void => {
  current = notice;
  listeners.forEach((notify) => notify());
};

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** "Killed 6 agents · 14 unread messages dropped."; the unread part is left out when none were dropped. */
export const killedText = (agents: number, unreadMessages: number): string =>
  `Killed ${plural(agents, 'agent')}${
    unreadMessages === 0 ? '' : ` · ${plural(unreadMessages, 'unread message')} dropped`
  }.`;

export const showKillNotice = (text: string): void => {
  publish({ id: nextId, text });
  nextId += 1;
};

export const dismissKillNotice = (): void => {
  publish(null);
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useKillNotice = (): KillNotice | null =>
  useSyncExternalStore(subscribe, () => current);
