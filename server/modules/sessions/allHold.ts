import { sessionsChanged } from './holdWake';

/*
 * What each user's owner-wide hold covers (pauseAll.ts): every session of the user, from the press of
 * Pause all or Stop all until Resume all or Kill all, a session created or first reached under it
 * included, because Pause all means no agent runs. A session idle or done when it is pressed is held
 * too: whatever would start its next run (an owner's message, a hub message, a watch wake, a report,
 * a dispatch) waits until the hold ends. Process memory; turns.ts reads it wherever a message is held,
 * and users.allPausedAt stores that a hold stands, so a restart comes back held
 * (holdEverySessionAfterRestart). The hold sits beside a session's own pause, never in place of it: a
 * session paused on its own stays paused when the owner resumes everyone.
 */

const allHolds = new Set<number>();

export const pausedAll = (userId: number): boolean => allHolds.has(userId);

// From now on every session of the user takes nothing new (pauseAll.ts). A hold that stands stays.
export const holdAllDeliveries = (userId: number): void => {
  allHolds.add(userId);
  sessionsChanged();
};

export const holdEverySessionAfterRestart = (userId: number): void => {
  allHolds.add(userId);
};

export const endAllHold = (userId: number): void => {
  allHolds.delete(userId);
};
