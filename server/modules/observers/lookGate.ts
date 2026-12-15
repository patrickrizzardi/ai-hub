import type { ObserverKey } from './store';

export const WORDS_LOOK_INTERVAL_MS = 3 * 60 * 1000;

export interface LookClock {
  now: () => number;
  after: (delayMs: number, run: () => void) => () => void;
}

const realClock: LookClock = {
  now: () => Date.now(),
  after: (delayMs, run) => {
    const timer = setTimeout(run, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

let activeClock: LookClock = realClock;

export const useLookClockForTests = (next: LookClock): void => {
  activeClock = next;
};

const activeLookClock: LookClock = {
  now: () => activeClock.now(),
  after: (delayMs, run) => activeClock.after(delayMs, run),
};

export interface LookGate {
  fire: (key: ObserverKey) => Promise<void>;
  fireWhenWordsStored: (key: ObserverKey) => Promise<void>;
  resumeIfWaiting: (key: ObserverKey) => Promise<void>;
}

interface KeyState {
  looking: boolean;
  dirty: boolean;
  lastLookAt: number | null;
  cancelDelayedLook: (() => void) | null;
}

export const keyOf = ({ userId, observerAgentId, rootSessionId }: ObserverKey): string =>
  `${userId}:${observerAgentId}:${rootSessionId}`;

export const lookGateOf = (
  look: (key: ObserverKey) => Promise<void>,
  observerIsBusy: (key: ObserverKey) => Promise<boolean>,
  clock: LookClock = activeLookClock,
  delayedLookFailed: (key: ObserverKey, error: unknown) => void = (key, error) => {
    console.error(`Observer ${key.observerAgentId} could not look at ${key.rootSessionId}`, error);
  },
): LookGate => {
  const states = new Map<string, KeyState>();

  const stateOf = (key: ObserverKey): KeyState => {
    const id = keyOf(key);
    const state = states.get(id) ?? {
      looking: false,
      dirty: false,
      lastLookAt: null,
      cancelDelayedLook: null,
    };
    states.set(id, state);
    return state;
  };

  const fire = async (key: ObserverKey): Promise<void> => {
    const state = stateOf(key);
    state.cancelDelayedLook?.();
    state.cancelDelayedLook = null;
    state.dirty = true;
    if (state.looking) return;
    state.looking = true;
    try {
      while (state.dirty) {
        if (await observerIsBusy(key)) return;
        state.dirty = false;
        state.lastLookAt = clock.now();
        await look(key);
      }
    } finally {
      state.looking = false;
    }
  };

  const fireWhenWordsStored = async (key: ObserverKey): Promise<void> => {
    const state = stateOf(key);
    const sinceLastLook = state.lastLookAt === null ? null : clock.now() - state.lastLookAt;
    if (sinceLastLook === null || sinceLastLook >= WORDS_LOOK_INTERVAL_MS) {
      await fire(key);
      return;
    }
    state.dirty = true;
    if (state.cancelDelayedLook !== null) return;
    state.cancelDelayedLook = clock.after(WORDS_LOOK_INTERVAL_MS - sinceLastLook, () => {
      state.cancelDelayedLook = null;
      fire(key).catch((error: unknown) => {
        delayedLookFailed(key, error);
      });
    });
  };

  const resumeIfWaiting = async (key: ObserverKey): Promise<void> => {
    const state = states.get(keyOf(key));
    if (state?.dirty === true && state.cancelDelayedLook === null) await fire(key);
  };

  return { fire, fireWhenWordsStored, resumeIfWaiting };
};
