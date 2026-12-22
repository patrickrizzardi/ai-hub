import type { SessionHold } from '@shared/validation/AgentControls';
import type { PauseAllState } from '@shared/validation/PauseAll';

import type { AgentLabel } from '../../agentControls/logic/holds';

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

/**
 * How a session's row reads: paused on its own (whether or not Pause all stands), or, while Pause all
 * stands, stopped or held by it; null for any other session.
 */
export interface RowPause {
  /** The owner paused this session on its own: Resume all leaves it paused, and its row has its own Resume. */
  readonly own: boolean;
  readonly stopping: boolean;
  readonly waiting: number;
  /** When the step it interrupted stopped, ISO text; null when no step of it was cut. */
  readonly stoppedAt: string | null;
}

export const rowPauseOf = (
  state: PauseAllState | undefined,
  sessionId: string,
): RowPause | null => {
  if (state === undefined) return null;
  const own = state.ownPaused.find((entry) => entry.sessionId === sessionId);
  if (own !== undefined) {
    return { own: true, stopping: false, waiting: own.waiting, stoppedAt: null };
  }
  if (!state.allPaused) return null;
  const session = state.sessions.find((entry) => entry.sessionId === sessionId);
  if (session === undefined) return null;
  return {
    own: false,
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

/** The left side of the bar at rest: running, paused (every single hold but Stop's), stopped, waiting. */
export interface BarCounts {
  readonly running: number;
  readonly leads: number;
  readonly agents: number;
  readonly paused: number;
  readonly stopped: number;
  readonly waiting: number;
}

export const barCountsOf = (state: PauseAllState | undefined): BarCounts => {
  if (state === undefined) {
    return { running: 0, leads: 0, agents: 0, paused: 0, stopped: 0, waiting: 0 };
  }
  const stopped = state.ownPaused.filter((entry) => entry.stopped).length;
  const runningIds = new Set(state.runningIds);
  const leads = new Set(state.runningLeadIds.filter((sessionId) => runningIds.has(sessionId))).size;
  return {
    running: state.running,
    leads,
    agents: state.running - leads,
    paused: state.pausedOwn - stopped,
    stopped,
    waiting: state.held,
  };
};

/**
 * Who set the holds an agent put on sessions of its own (not the owner's): each agent once, as the
 * session's own hold records it. A hold from before the hub recorded who set it reads "an agent".
 * `holdOf` gives a session's hold, or null when the session is not loaded.
 */
export const agentHoldSetters = (
  state: PauseAllState,
  holdOf: (sessionId: string) => SessionHold | null,
  agentLabel: AgentLabel,
): Array<string> => [
  ...new Set(
    state.ownPaused
      .filter((entry) => !entry.owner)
      .map((entry) => {
        const hold = holdOf(entry.sessionId);
        return hold === null || hold.agentId === null ? 'an agent' : agentLabel(hold.agentId);
      }),
  ),
];
