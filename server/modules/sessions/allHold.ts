import { sessionChanged } from './holdWake';

/*
 * What each user's owner-wide hold covers (pauseAll.ts): the `sessions` that had a run open when a
 * Pause all or Stop all was pressed, so an idle or done session is left alone; a later press adds
 * the sessions running then. The one exception is a hold brought back after a restart, which covers
 * `every` session of the user (holdEverySessionAfterRestart), since the restart ended every run and
 * the stored hold does not say which sessions it covered. The hold sits beside a session's own
 * pause, never in place of it: a session paused on its own stays paused when the owner resumes
 * everyone. Process memory; turns.ts reads it wherever a message is held, and users.allPausedAt
 * stores that a hold stands.
 */

interface AllHold {
  every: boolean;
  sessions: Set<string>;
}

const allHolds = new Map<number, AllHold>();

// Whether the user's owner-wide hold stands; coveredByAllHold says which sessions it holds.
export const pausedAll = (userId: number): boolean => allHolds.has(userId);

// Whether the user's owner-wide hold covers this session.
export const coveredByAllHold = (sessionId: string, userId: number): boolean => {
  const covers = allHolds.get(userId);
  return covers !== undefined && (covers.every || covers.sessions.has(sessionId));
};

// From now on the sessions named take nothing new (pauseAll.ts). A hold that stands keeps what it
// covers; the sessions named are added to it. O(sessions named) time.
export const holdAllDeliveries = (userId: number, sessionIds: Iterable<string>): void => {
  const hold = allHolds.get(userId) ?? { every: false, sessions: new Set<string>() };
  const named = [...sessionIds];
  for (const sessionId of named) hold.sessions.add(sessionId);
  allHolds.set(userId, hold);
  for (const sessionId of named) sessionChanged(sessionId);
};

// The stored hold of a user, restored at startup (pauseAll.ts restoreAllPauses): it covers every
// session of the user, one created later included, until Resume all or Kill all ends it.
export const holdEverySessionAfterRestart = (userId: number): void => {
  allHolds.set(userId, { every: true, sessions: new Set<string>() });
};

// Ends the user's owner-wide hold (turns.ts resumeAllDeliveries, dropAllHeld).
export const endAllHold = (userId: number): void => {
  allHolds.delete(userId);
};
