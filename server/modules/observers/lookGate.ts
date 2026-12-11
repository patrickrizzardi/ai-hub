import type { ObserverKey } from './store';

export interface LookGate {
  fire: (key: ObserverKey) => Promise<void>;
  resumeIfWaiting: (key: ObserverKey) => Promise<void>;
}

interface KeyState {
  looking: boolean;
  dirty: boolean;
}

export const keyOf = ({ userId, observerAgentId, rootSessionId }: ObserverKey): string =>
  `${userId}:${observerAgentId}:${rootSessionId}`;

export const lookGateOf = (
  look: (key: ObserverKey) => Promise<void>,
  observerIsBusy: (key: ObserverKey) => Promise<boolean>,
): LookGate => {
  const states = new Map<string, KeyState>();

  const fire = async (key: ObserverKey): Promise<void> => {
    const id = keyOf(key);
    const state = states.get(id) ?? { looking: false, dirty: false };
    states.set(id, state);
    state.dirty = true;
    if (state.looking) return;
    state.looking = true;
    try {
      while (state.dirty) {
        if (await observerIsBusy(key)) return;
        state.dirty = false;
        await look(key);
      }
    } finally {
      state.looking = false;
    }
  };

  const resumeIfWaiting = async (key: ObserverKey): Promise<void> => {
    if (states.get(keyOf(key))?.dirty === true) await fire(key);
  };

  return { fire, resumeIfWaiting };
};
