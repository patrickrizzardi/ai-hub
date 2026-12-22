import { useSyncExternalStore } from 'react';

import type { StuckOn } from '@shared/validation/Walkthrough';

export interface StuckNote extends StuckOn {
  readonly sessionId: string;
  readonly label: string;
  readonly focusRequest: number;
}

let notes: ReadonlyMap<string, StuckNote> = new Map();
let requests = 0;
const listeners = new Set<() => void>();

const publish = (next: ReadonlyMap<string, StuckNote>): void => {
  notes = next;
  listeners.forEach((notify) => notify());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const setStuckNote = (input: Omit<StuckNote, 'focusRequest'>): void => {
  requests += 1;
  publish(new Map(notes).set(input.sessionId, { ...input, focusRequest: requests }));
};

export const clearStuckNote = (sessionId: string): void => {
  if (!notes.has(sessionId)) {
    return;
  }
  const next = new Map(notes);
  next.delete(sessionId);
  publish(next);
};

export const useStuckNote = (sessionId: string): StuckNote | undefined =>
  useSyncExternalStore(subscribe, () => notes.get(sessionId));

export const peekStuckNote = (sessionId: string): StuckNote | undefined => notes.get(sessionId);
