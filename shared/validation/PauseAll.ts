import * as v from 'valibot';

/*
 * The owner's pause of the running sessions at once (server/modules/sessions/pauseAll.ts), one state
 * per user. Pause all and Stop all end the running step of every session that has a run open when
 * it is pressed and, from then on, start no run for any session of the user, an idle or done one
 * included: the user's messages, the hub's messages, reports going up the chain, board, CI and run
 * wakes, observer wakes and dispatches are held, in order, per session. An idle session is listed only
 * once something waits for it. Resume all ends the hold and hands every held queue over in order, so the agents carry on;
 * a session paused on its own (a session's `pause`, shared/validation/Session.ts, or pause_agent)
 * is released too. Held messages are process memory, so a hub restart keeps the hold (stored: migration
 * 125 the time, users.allPausedKind the verb) as the same verb, covering every session; a hold stored
 * before the verb was kept comes back as a Stop all. What was held is lost.
 *
 * Pause all, and Resume all, answer the fresh state and also push it to the user's clients as a
 * `pauseAll` rowUpdated (shared/validation/RowUpdated.ts); GET returns it on page load and after a
 * reconnect.
 *
 *  - allPaused  true while the owner-wide hold is in force, from Pause all or Stop all; it holds
 *               every session of the user
 *  - kind       'pause' (Pause all: each run's running tool call finishes, then it is held, nothing
 *               lost) or 'stop' (Stop all: every run interrupted now); null while allPaused is
 *               false. Stop all while Pause all holds changes it to 'stop' (Pause all then adds to it, and it stays 'stop'). Kill all ends the hold
 *               (allPaused false, nothing waits); see shared/validation/AgentControls.ts
 *  - pausedAt   when the hold began, ISO text; null while allPaused is false
 *  - toStop     how many runs were open when this hold began, plus those each later press covered; 0 while allPaused is false. The
 *               bar reads "toStop - running of toStop stopped" from it and `running`
 *  - running    how many of the user's sessions still have a run open; while allPaused, the runs the
 *               hold is still ending: it falls to 0 as they end and no run starts meanwhile; the
 *               state is also pushed as each run starts or ends
 *  - runningIds the sessions `running` counts, so any other count of running sessions (the Agents
 *               panel's, a session's agents running below it) is taken from this one list
 *  - runningLeadIds  the sessions of `runningIds` that have dispatched an agent of their own (a child
 *               session not retired), the bar's "leads": the rest of `runningIds` are its "agents", so
 *               leads and agents always add up to `running`
 *  - runningByProject  those same running sessions split by project, the one definition of "running" the
 *               projects list reads: a session counts toward its own project, else its nearest
 *               ancestor's (dispatcher, or for an observer the session it watches); one no project
 *               owns is in none, so the entries sum to at most `running`
 *  - held       how many messages the user's sessions hold in all, whichever pause holds them
 *  - sessions   while allPaused, each session still being stopped or pausing (stopping true) and each one held only
 *               by this pause, for the Sessions page's rows: waiting is how many messages it holds,
 *               cut whether this pause interrupted a running step of it. A session paused on its
 *               own is not listed once stopped; its own pause shows it. The agents that start on
 *               Resume all are the listed sessions with something waiting
 *  - pausedOwn  how many of the user's sessions are held on their own (a per-agent hold of the owner's,
 *               or an agent's), not counting retired sessions; Resume all releases both
 *  - ownPaused  those sessions, each with how many messages it holds (waiting), for their rows on the
 *               Sessions page; held, in all, counts these messages too. Filled whether or not
 *               allPaused is true
 */
const OwnPausedSessionSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  waiting: v.pipe(v.number(), v.integer(), v.minValue(0)),
  // the owner's hold stands on it rather than an agent's alone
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

const RunningInProjectSchema = v.object({
  projectId: v.pipe(v.number(), v.integer()),
  running: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

export const PauseAllStateSchema = v.object({
  allPaused: v.boolean(),
  kind: v.nullable(v.picklist(['pause', 'stop'])),
  pausedAt: v.nullable(v.string()),
  toStop: v.pipe(v.number(), v.integer(), v.minValue(0)),
  running: v.pipe(v.number(), v.integer(), v.minValue(0)),
  runningIds: v.array(v.pipe(v.string(), v.uuid())),
  runningLeadIds: v.array(v.pipe(v.string(), v.uuid())),
  runningByProject: v.array(RunningInProjectSchema),
  held: v.pipe(v.number(), v.integer(), v.minValue(0)),
  sessions: v.array(PauseAllSessionSchema),
  pausedOwn: v.pipe(v.number(), v.integer(), v.minValue(0)),
  ownPaused: v.array(OwnPausedSessionSchema),
});

export type PauseAllState = v.InferOutput<typeof PauseAllStateSchema>;
