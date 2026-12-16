/*
 * The blocking waits of a session (wait_for_agents, wait_for_checks) hear when a session's state
 * changes in a way that can end them:
 *  - a hold lands on a session (turns.ts holdDeliveries, allHold.ts holdAllDeliveries, for every session). A hold lets
 *    the running tool call finish first (holdInterrupt.ts pauseAtToolBoundary), so a wait on agents
 *    that the same hold has frozen would last its whole limit: the hold waits for the call and the
 *    call waits for the agents. A wait listens for its own session, and a wait_for_agents also for
 *    every session it waits on, since held agents never report (waitStalled.ts);
 *  - a session stops running (turns.ts settleIfIdle), which a killed run does without handing a
 *    report to anyone who waits.
 * Imports nothing, so allHold.ts and turns.ts, which change those states, can call it. Process
 * memory, like the waits themselves.
 */

const wakes = new Map<string, Set<() => void>>();

/*
 * Calls `wake` each time the session's state changes after this call, until the returned function
 * withdraws it; withdraw on every way out of the wait. A hold already standing is not seen here:
 * holdSignal.ts and waitStalled.ts read it.
 */
export const onSessionChange = (sessionId: string, wake: () => void): (() => void) => {
  const set = wakes.get(sessionId) ?? new Set<() => void>();
  wakes.set(sessionId, set);
  set.add(wake);
  return () => {
    set.delete(wake);
    if (set.size === 0 && wakes.get(sessionId) === set) wakes.delete(sessionId);
  };
};

export const sessionsChanged = (): void => {
  for (const sessionId of [...wakes.keys()]) sessionChanged(sessionId);
};

// The session's state changed (a hold landed on it, or it stopped running): wakes the waits that
// listen to it, which look again and ignore a change that does not concern them. O(listeners of the
// session) time.
export const sessionChanged = (sessionId: string): void => {
  const set = wakes.get(sessionId);
  if (set === undefined) return;
  for (const wake of [...set]) wake();
};
