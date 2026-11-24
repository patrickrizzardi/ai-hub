import type { PauseAllState } from '@shared/validation/PauseAll';

/*
 * What the Sessions page and the bar read off the owner-wide pause (shared/validation/PauseAll.ts).
 * The server lists each session it is still stopping or holds; everything shown as a count of
 * agents is counted from that list.
 */

export interface PauseCounts {
  /** Sessions whose running step Pause all is still ending. */
  readonly stopping: number;
  /** Sessions Pause all holds, not counting those still stopping. */
  readonly held: number;
  /** Held sessions with a message waiting: the agents that start when Resume all is clicked. */
  readonly starting: number;
}

export const pauseCountsOf = (state: PauseAllState | undefined): PauseCounts => {
  const sessions = state?.sessions ?? [];
  const stopping = sessions.filter((session) => session.stopping).length;
  const held = sessions.filter((session) => !session.stopping);
  return {
    stopping,
    held: held.length,
    starting: held.filter((session) => session.waiting > 0).length,
  };
};

/** How a session's row reads while Pause all stands; null for a session it neither stops nor holds. */
export interface RowPause {
  readonly stopping: boolean;
  readonly waiting: number;
  /** When the step it interrupted stopped, ISO text; null when no step of it was cut. */
  readonly stoppedAt: string | null;
}

export const rowPauseOf = (
  state: PauseAllState | undefined,
  sessionId: string,
): RowPause | null => {
  if (state === undefined || !state.allPaused) return null;
  const session = state.sessions.find((entry) => entry.sessionId === sessionId);
  if (session === undefined) return null;
  return {
    stopping: session.stopping,
    waiting: session.waiting,
    stoppedAt: session.cut ? state.pausedAt : null,
  };
};

/** "14:02", the hour and minute of an instant, 24-hour. */
export const timeOfDay = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The messages Pause all holds, once every run has stopped; 0 before then and when nothing is paused. */
export const heldMessagesOf = (state: PauseAllState | undefined): number =>
  state !== undefined && state.allPaused && state.running === 0 ? state.held : 0;
