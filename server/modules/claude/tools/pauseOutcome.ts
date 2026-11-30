import type { SessionPause } from '../../../../shared/validation/Session';

// What pause_agent, stop_agent and resume_agent answer (pauseAgent.ts, stopAgent.ts, sessions/pause.ts);
// contract.ts re-exports them.

// A session below a paused one that the pause paused too, and whether its run is still going.
export interface PausedBelow {
  sessionId: string;
  pause: Exclude<SessionPause, 'none'>;
}

// A pause or a stop: whether the session was held already, and whether its run is still going (pausing:
// a pause waits for the running tool call; a stop answers once the run has been interrupted); and every
// session below it, at any depth, that this call paused (one already paused is left as it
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
  | { sessionId: string; state: 'resumed'; held: number; started: boolean; heldByOwner: boolean }
  | { sessionId: string; state: 'noPlace'; held: number; reason: string };

// A resume: of a session that was not paused (nothing done to it), or how many held messages it
// handed over and whether they started a new run (else they went into the run still going); and
// the sessions below it that its own pause held, which are resumed with it. heldByOwner: the owner's
// hold still holds the session, so nothing started and it stays held until he releases it.
export type ResumeOutcome =
  | { sessionId: string; state: 'notPaused'; heldByOwner: boolean; below: Array<ResumedBelow> }
  | {
      sessionId: string;
      state: 'resumed';
      held: number;
      started: boolean;
      heldByOwner: boolean;
      below: Array<ResumedBelow>;
    };

// The holds a session was created under, each of whom releases it (null in a dispatch's answer when
// none): `owner` the owner's own Pause or Stop on the caller, `ownerWide` his Pause all or Stop all,
// `agent` a lead's pause_agent or stop_agent.
export interface CreatedHeld {
  owner: boolean;
  ownerWide: boolean;
  agent: boolean;
}
