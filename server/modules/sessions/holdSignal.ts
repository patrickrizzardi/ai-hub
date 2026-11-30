import { heldNow } from './holdState';
import { onSessionChange } from './holdWake';

/*
 * A signal that aborts once the session is held: at once when a hold stands already (the owner's,
 * an agent's or the owner-wide one covering it), else when one lands. A blocking wait that loses
 * nothing by answering early listens to it (holdWake.ts says why). `stop` withdraws the listener;
 * call it when the wait ends.
 */
export const holdSignal = (
  sessionId: string,
  userId: number,
): { signal: AbortSignal; stop: () => void } => {
  const held = new AbortController();
  if (heldNow(sessionId, userId)) held.abort();
  // woken by any change of the session; only a hold that stands now ends the wait
  const stop = onSessionChange(sessionId, () => {
    if (heldNow(sessionId, userId)) held.abort();
  });
  return { signal: held.signal, stop };
};
