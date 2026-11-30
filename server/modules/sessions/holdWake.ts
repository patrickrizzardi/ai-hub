/*
 * The blocking waits of a session (wait_for_agents, wait_for_checks) end when a hold lands on that
 * session. A hold lets the running tool call finish first (holdInterrupt.ts pauseAtToolBoundary), and
 * a wait on agents that the same hold has frozen would otherwise last its whole limit: the hold waits
 * for the call and the call waits for the agents. This registry is how a hold reaches the waits of
 * its session. Imports nothing, so allHold.ts and turns.ts, which place the holds, can call it.
 * Process memory, like the waits themselves.
 */

const wakes = new Map<string, Set<() => void>>();

/*
 * Calls `wake` once, when a hold lands on the session after this call; returns what withdraws it.
 * A hold already standing is not seen here: holdSignal.ts reads it.
 */
export const onHoldLanded = (sessionId: string, wake: () => void): (() => void) => {
  const set = wakes.get(sessionId) ?? new Set<() => void>();
  wakes.set(sessionId, set);
  set.add(wake);
  return () => {
    set.delete(wake);
    if (set.size === 0 && wakes.get(sessionId) === set) wakes.delete(sessionId);
  };
};

// A hold landed on the session (turns.ts holdDeliveries, allHold.ts holdAllDeliveries): wakes its
// waits. O(waits of the session) time.
export const holdLanded = (sessionId: string): void => {
  const set = wakes.get(sessionId);
  if (set === undefined) return;
  wakes.delete(sessionId);
  for (const wake of set) wake();
};
