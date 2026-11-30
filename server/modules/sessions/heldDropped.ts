/*
 * Told when a kill dropped what an idle session held (turns.ts dropHeld): the work that session was
 * keeping for its report (reports.ts) is then not continued by any run. Kept apart from turns.ts,
 * which only announces it.
 */
type DroppedListener = (sessionId: string) => void;

const listeners = new Set<DroppedListener>();

export const onHeldDropped = (listener: DroppedListener): void => {
  listeners.add(listener);
};

export const heldDropped = (sessionId: string): void => {
  for (const listener of listeners) listener(sessionId);
};
