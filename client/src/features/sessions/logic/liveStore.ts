import { useSyncExternalStore } from 'react';

import type { LiveAction, LiveSession, LiveState } from './live';
import { emptyLive, liveReducer } from './live';

/**
 * The live state held outside React, so the socket can fold an event in and read the result in the
 * same tick (the turn count a settle needs) instead of waiting for a render.
 */
export interface LiveStore {
  readonly get: () => LiveState;
  /** Applies the action and returns the new state. */
  readonly dispatch: (action: LiveAction) => LiveState;
  readonly subscribe: (listener: () => void) => () => void;
}

export const createLiveStore = (): LiveStore => {
  let state: LiveState = {};
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    dispatch: (action) => {
      state = liveReducer(state, action);
      listeners.forEach((notify) => notify());
      return state;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

/** One session's live state; the empty state for an id nothing has streamed. */
export const useLiveSession = (store: LiveStore, id: string | null): LiveSession =>
  useSyncExternalStore(store.subscribe, () =>
    id === null ? emptyLive : (store.get()[id] ?? emptyLive),
  );
