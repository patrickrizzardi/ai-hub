import type { SessionPause } from '../../../../shared/validation/Session';

// What pause_agent and resume_agent answer (pauseAgent.ts, sessions/pause.ts); contract.ts re-exports them.

// A session below a paused one that the pause paused too, and whether its run is still going.
export interface PausedBelow {
  sessionId: string;
  pause: Exclude<SessionPause, 'none'>;
}

// A pause: whether the session was paused already, and whether its run is still going (pausing);
// and every session below it, at any depth, that this call paused (one already paused is left as it
// was and not listed).
export interface PauseOutcome {
  sessionId: string;
  pause: Exclude<SessionPause, 'none'>;
  already: boolean;
  below: Array<PausedBelow>;
}

// A session below a resumed one: resumed, with how many held messages it handed over and whether
// they started a new run (else they went into the run still going); or left paused because no
// place under the user's width limit or its seat's cap was free for the run its held messages start.
export type ResumedBelow =
  | { sessionId: string; state: 'resumed'; held: number; started: boolean }
  | { sessionId: string; state: 'noPlace'; held: number; reason: string };

// A resume: of a session that was not paused (nothing done to it), or how many held messages it
// handed over and whether they started a new run (else they went into the run still going); and
// the sessions below it that its own pause held, which are resumed with it.
export type ResumeOutcome =
  | { sessionId: string; state: 'notPaused'; below: Array<ResumedBelow> }
  | {
      sessionId: string;
      state: 'resumed';
      held: number;
      started: boolean;
      below: Array<ResumedBelow>;
    };
