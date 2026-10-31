import type { AgentReport } from '../claude/tools/contract';

/*
 * How the hub reaches a session from outside the run that addressed it: a question to the agent
 * that dispatched the asker (hubOps.ts), and the hand-over's note and take-back (handover.ts).
 *
 * A session's inbox is the dispatch its own hub ops were built with (hubOps.ts createHubOps), so a
 * message through it goes the way a wake-up does: into the session's running run, else starting
 * one, held while the session is paused, and taking no place under the width limit or the seat's
 * cap. It is set each time the session's tools are built, so a session with no hub tools, or one
 * that has had no run in this hub process, has none, and nothing here can start a run of it.
 *
 * A take-back ends every wait_for_agents on the session as if the session had reported
 * (reportToWaits); a wait listens for it beside its report (awaitTakeBack).
 */

type Inbox = (text: string, fromSessionId: string | null) => Promise<void>;

const inboxes = new Map<string, Inbox>();

export const setInbox = (sessionId: string, inbox: Inbox): void => {
  inboxes.set(sessionId, inbox);
};

export const inboxOf = (sessionId: string): Inbox | undefined => inboxes.get(sessionId);

// A hub message into the session, sent by another session or with null by the hub itself; false
// when the session has no inbox (see the header).
export const sendHubMessage = async (
  sessionId: string,
  text: string,
  fromSessionId: string | null,
): Promise<boolean> => {
  const inbox = inboxes.get(sessionId);
  if (inbox === undefined) return false;
  await inbox(text, fromSessionId);
  return true;
};

// Each listener takes the report unless its wait has already taken the session's own, and says
// whether it took it.
const takeBackListeners = new Map<string, Set<(report: AgentReport) => boolean>>();

// Ends every wait on the session with this report; false when no wait took it.
export const reportToWaits = (report: AgentReport): boolean => {
  const listening = [...(takeBackListeners.get(report.sessionId) ?? [])];
  return listening.map((listener) => listener(report)).some(Boolean);
};

export interface TakeBackWaiter {
  report: Promise<AgentReport>;
  // the take-back's report once this wait took it
  taken: () => AgentReport | null;
  // stops listening
  stop: () => void;
}

// One wait's listener for a take-back of the session; `reported` says the wait has the session's
// own report already, so the take-back goes elsewhere.
export const awaitTakeBack = (sessionId: string, reported: () => boolean): TakeBackWaiter => {
  const { promise, resolve } = Promise.withResolvers<AgentReport>();
  let taken: AgentReport | null = null;
  const listener = (report: AgentReport): boolean => {
    if (taken !== null || reported()) return false;
    taken = report;
    resolve(report);
    return true;
  };
  const listening = takeBackListeners.get(sessionId) ?? new Set();
  takeBackListeners.set(sessionId, listening);
  listening.add(listener);
  return {
    report: promise,
    taken: () => taken,
    stop: () => {
      listening.delete(listener);
      if (listening.size === 0 && takeBackListeners.get(sessionId) === listening) {
        takeBackListeners.delete(sessionId);
      }
    },
  };
};
