import { heldCount } from './holdState';
import type { Owned, StartTurn } from './turns';

type Turn = ReturnType<StartTurn>;

export interface Running {
  turn: Turn;
  userId: number;
  agentId: number;
  noted: Set<string>;
  said: Set<string>;
  start: StartTurn;
}

export const running = new Map<string, Running>();

export const runningTurn = (sessionId: string): Turn | undefined => running.get(sessionId)?.turn;

export const unreadCount = (sessionId: string): number =>
  heldCount(sessionId) + (running.get(sessionId)?.turn.pending?.() ?? 0);

export const runningCount = (userId: number): number => {
  let count = 0;
  for (const entry of running.values()) if (entry.userId === userId) count += 1;
  return count;
};

export const runningSessionIds = (userId: number): Array<string> => {
  const ids: Array<string> = [];
  for (const [sessionId, entry] of running) if (entry.userId === userId) ids.push(sessionId);
  return ids;
};

export const runningStarter = (
  sessionId: string,
): { start: StartTurn; owner: Owned } | undefined => {
  const entry = running.get(sessionId);
  if (entry === undefined) return undefined;
  const { start, userId, agentId } = entry;
  return { start, owner: { sessionId, userId, agentId } };
};
