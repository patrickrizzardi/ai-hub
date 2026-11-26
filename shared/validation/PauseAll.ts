import * as v from 'valibot';

/*
 * The owner's pause of the running sessions at once (server/modules/sessions/pauseAll.ts), one state
 * per user. Pause all and Stop all end the running step of every session that has a run open when
 * it is pressed and, from then on, start no run for those sessions: the user's messages, the hub's messages,
 * reports going up the chain, board wakes and dispatches for them are held, in order, per session.
 * A session with no run open then (idle, done) is left alone: it is not shown as paused or stopped,
 * and a message to it runs it as if there were no hold; pressing Pause all or Stop all again adds the
 * sessions that run by then. Resume all ends the hold and hands every held queue over in order, so the agents carry on;
 * a session paused on its own (a session's `pause`, shared/validation/Session.ts, or pause_agent)
 * stays paused. Held messages are process memory, so a hub restart keeps the hold (stored, migration
 * 125) as a Stop all covering every session and loses what was held.
 *
 * Pause all, and Resume all, answer the fresh state and also push it to the user's clients as a
 * `pauseAll` rowUpdated (shared/validation/RowUpdated.ts); GET returns it on page load and after a
 * reconnect.
 *
 *  - allPaused  true while the owner-wide hold is in force, from Pause all or Stop all; it holds
 *               only the sessions that were running when it was pressed (`sessions`), and after a
 *               restart every session
 *  - kind       'pause' (Pause all: each run's running tool call finishes, then it is held, nothing
 *               lost) or 'stop' (Stop all: every run interrupted now); null while allPaused is
 *               false. Stop all while Pause all holds changes it to 'stop' (Pause all then adds to it, and it stays 'stop'). Kill all ends the hold
 *               (allPaused false, nothing waits); see shared/validation/AgentControls.ts
 *  - pausedAt   when the hold began, ISO text; null while allPaused is false
 *  - toStop     how many runs were open when this hold began, plus those each later press covered; 0 while allPaused is false. The
 *               bar reads "toStop - running of toStop stopped" from it and `running`
 *  - running    how many of the user's sessions still have a run open; while allPaused, how many
 *               the hold covers (a run that started for a session it does not cover is not
 *               counted): it falls to 0 as the interrupted runs end; the state is also pushed as
 *               each run starts or ends
 *  - held       how many messages the user's sessions hold in all, whichever pause holds them
 *  - sessions   while allPaused, each session still being stopped or pausing (stopping true) and each one held only
 *               by this pause, for the Sessions page's rows: waiting is how many messages it holds,
 *               cut whether this pause interrupted a running step of it. A session paused on its
 *               own is not listed once stopped; its own pause shows it. The agents that start on
 *               Resume all are the listed sessions with something waiting
 *  - pausedOwn  how many of the user's sessions are held on their own (a per-agent hold of the owner's,
 *               or an agent's), not counting retired sessions; Resume all releases the owner's and
 *               leaves an agent's
 *  - ownPaused  those sessions, each with how many messages it holds (waiting), for their rows on the
 *               Sessions page; held, in all, counts these messages too. Filled whether or not
 *               allPaused is true
 */
const OwnPausedSessionSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  waiting: v.pipe(v.number(), v.integer(), v.minValue(0)),
  // the owner's hold stands on it (Resume all releases it) rather than an agent's alone (it stays)
  owner: v.boolean(),
  // the hold came from a Stop, so its step was cut
  stopped: v.boolean(),
});

const PauseAllSessionSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  stopping: v.boolean(),
  waiting: v.pipe(v.number(), v.integer(), v.minValue(0)),
  cut: v.boolean(),
});

export const PauseAllStateSchema = v.object({
  allPaused: v.boolean(),
  kind: v.nullable(v.picklist(['pause', 'stop'])),
  pausedAt: v.nullable(v.string()),
  toStop: v.pipe(v.number(), v.integer(), v.minValue(0)),
  running: v.pipe(v.number(), v.integer(), v.minValue(0)),
  held: v.pipe(v.number(), v.integer(), v.minValue(0)),
  sessions: v.array(PauseAllSessionSchema),
  pausedOwn: v.pipe(v.number(), v.integer(), v.minValue(0)),
  ownPaused: v.array(OwnPausedSessionSchema),
});

export type PauseAllState = v.InferOutput<typeof PauseAllStateSchema>;
