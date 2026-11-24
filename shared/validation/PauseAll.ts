import * as v from 'valibot';

/*
 * The owner's pause of every session at once (server/modules/sessions/pauseAll.ts), one state per
 * user. Pause all stops every running step of every session of the user at once and, from then on,
 * starts no run for any of them: the user's messages, the hub's messages, reports going up the
 * chain, board wakes, dispatches and sessions the hub starts are all held, in order, per session. A
 * session created while it holds is born held. Resume all ends it and hands every held queue over in
 * order, so the agents carry on; a session paused on its own (a session's `pause`,
 * shared/validation/Session.ts, or pause_agent) stays paused. Held messages are process memory, so
 * a hub restart keeps the pause (stored, migration 125) and loses what was held.
 *
 * Pause all, and Resume all, answer the fresh state and also push it to the user's clients as a
 * `pauseAll` rowUpdated (shared/validation/RowUpdated.ts); GET returns it on page load and after a
 * reconnect.
 *
 *  - allPaused  true while the owner-wide pause is in force
 *  - pausedAt   when Pause all was pressed, ISO text; null while allPaused is false
 *  - toStop     how many runs were open when this Pause all began; 0 while allPaused is false. The
 *               bar reads "toStop - running of toStop stopped" from it and `running`
 *  - running    how many of the user's sessions still have a run open: while allPaused it falls to 0
 *               as the interrupted runs end, and the answer of Pause all waits for that; the state
 *               is also pushed as each run starts or ends
 *  - held       how many messages the user's sessions hold in all, whichever pause holds them
 *  - sessions   while allPaused, each session still being stopped (stopping true) and each one held only
 *               by this pause, for the Sessions page's rows: waiting is how many messages it holds,
 *               cut whether this pause interrupted a running step of it. A session paused on its
 *               own is not listed once stopped; its own pause shows it. The agents that start on
 *               Resume all are the listed sessions with something waiting
 *  - pausedOwn  how many of the user's sessions are paused on their own, which Resume all leaves paused
 *  - ownPaused  those sessions, each with how many messages it holds (waiting), for their rows on the
 *               Sessions page; held, in all, counts these messages too. Filled whether or not
 *               allPaused is true
 */
const OwnPausedSessionSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  waiting: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

const PauseAllSessionSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  stopping: v.boolean(),
  waiting: v.pipe(v.number(), v.integer(), v.minValue(0)),
  cut: v.boolean(),
});

export const PauseAllStateSchema = v.object({
  allPaused: v.boolean(),
  pausedAt: v.nullable(v.string()),
  toStop: v.pipe(v.number(), v.integer(), v.minValue(0)),
  running: v.pipe(v.number(), v.integer(), v.minValue(0)),
  held: v.pipe(v.number(), v.integer(), v.minValue(0)),
  sessions: v.array(PauseAllSessionSchema),
  pausedOwn: v.pipe(v.number(), v.integer(), v.minValue(0)),
  ownPaused: v.array(OwnPausedSessionSchema),
});

export type PauseAllState = v.InferOutput<typeof PauseAllStateSchema>;
