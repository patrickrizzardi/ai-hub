/*
 * What each user's owner-wide hold covers (pauseAll.ts): `every` for a Stop all (every session of the
 * user, one created later included), else only the `sessions` that had a run open when a Pause all
 * was pressed, so an idle session is left alone. The hold sits beside a session's own pause, never
 * in place of it: a session paused on its own stays paused when the owner resumes everyone. Process
 * memory; turns.ts reads it wherever a message is held, and users.allPausedAt stores that a hold
 * stands (restoreAllPauses brings it back as a Stop all).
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

// From now on the sessions named take nothing new, or with 'every' every session of the user does
// (pauseAll.ts). A hold that already covers every session keeps doing so; naming sessions adds them
// to what is covered. O(sessions named) time.
export const holdAllDeliveries = (userId: number, covers: 'every' | Iterable<string>): void => {
  const hold = allHolds.get(userId) ?? { every: false, sessions: new Set<string>() };
  if (covers === 'every') hold.every = true;
  else for (const sessionId of covers) hold.sessions.add(sessionId);
  allHolds.set(userId, hold);
};

// Ends the user's owner-wide hold (turns.ts resumeAllDeliveries, dropAllHeld).
export const endAllHold = (userId: number): void => {
  allHolds.delete(userId);
};
