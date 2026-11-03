/*
 * Which agents have a running session: the turns running in this process (turns.ts), counted per
 * agent. An agent is live from the moment one of its sessions starts a turn until that turn has
 * ended and left the running set, which is the same set the hub's maxRunningSessions limit counts
 * (runningCount). A session between two turns (an interrupt's gap, a re-delivery) is not running,
 * so the agent is idle there; the listener hears both changes, and a reader gets the state as it
 * is when it asks.
 *
 * This module holds only the state and the listeners, with no imports, so the library's agent
 * views can ask it without importing the session code that fills it. Process memory, like the
 * turns: a restart forgets it, and with it the turns themselves.
 */

interface Live {
  userId: number;
  // the running sessions of the agent, by id
  sessions: Set<string>;
}

const live = new Map<number, Live>();

// userId and agentId of the agent whose liveness changed, and what it is now.
type LiveListener = (userId: number, agentId: number, isLive: boolean) => void;

const listeners = new Set<LiveListener>();

// Registering the same function twice registers it once.
export const onLiveChange = (listener: LiveListener): void => {
  listeners.add(listener);
};

export const isAgentLive = (agentId: number): boolean => live.has(agentId);

// The agent's sessions with a turn running now, by id.
export const runningSessionsOf = (agentId: number): Array<string> => [
  ...(live.get(agentId)?.sessions ?? []),
];

export interface RunningSession {
  sessionId: string;
  userId: number;
  agentId: number;
}

// A session's turn has started running. A listener that throws does not stop the others or the turn.
export const sessionRunning = ({ sessionId, userId, agentId }: RunningSession): void => {
  const entry = live.get(agentId);
  if (entry !== undefined) {
    entry.sessions.add(sessionId);
    return;
  }
  live.set(agentId, { userId, sessions: new Set([sessionId]) });
  tell(userId, agentId, true);
};

// A session's turn has left the running set.
export const sessionIdle = ({ sessionId, agentId }: RunningSession): void => {
  const entry = live.get(agentId);
  if (entry === undefined || !entry.sessions.delete(sessionId) || entry.sessions.size > 0) return;
  live.delete(agentId);
  tell(entry.userId, agentId, false);
};

const tell = (userId: number, agentId: number, isLive: boolean): void => {
  for (const listener of listeners) {
    try {
      listener(userId, agentId, isLive);
    } catch (error) {
      console.error('A live-agent listener failed', error);
    }
  }
};
