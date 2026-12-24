import * as v from 'valibot';

/*
 * Pause, Stop and Kill: the owner's three controls over agents, per agent and for all of them
 * (server/modules/sessions/controls.ts, pauseAll.ts). The same three are the agents' tools
 * pause_agent, stop_agent and kill_agent (server/modules/claude/tools/), with resume_agent to undo
 * a hold.
 *
 *  - Pause  the running tool call finishes, then the agent is held; nothing is lost. A run with no
 *           tool call open holds after its next tool call, or when the run ends, whichever is first
 *  - Stop   the running step and its commands are interrupted now and the agent is held; the cut
 *           step's partial output and unwritten text are lost. What waits is delivered in order on
 *           resume, behind a note that the agent was stopped mid-step
 *  - Kill   the step, its commands and the messages the agent had not read are dropped, no report
 *           goes up to its lead, and any hold on it is cleared. The session stays and can be
 *           messaged again; nothing waits
 *
 * A per-agent verb acts on that one session only: the agents it dispatched keep running, and
 * their reports wait for it behind its hold. Kill all, Pause all and Stop all act on every session of the user: the running steps end
 * (Pause all and Stop all hold them) and no session, an idle or done one included, starts a run until
 * Resume all.
 *
 * Who set a hold (SessionHold). The owner's hold (the owner's per-agent button, or an "all" button)
 * holds every message, dispatch and hub message for the session too (Pause all's and Stop all's cover
 * every session of the user), and only the owner releases
 * it: a lead's message, dispatch or resume_agent never starts the agent. An agent's hold (a lead's
 * pause_agent or stop_agent) is released by that agent, any lead above it, or the owner. A session
 * can carry both; then it stays held until the owner releases his. Resume all releases every hold
 * on every session of the user, the agents' included; the owner's per-agent Resume releases every
 * hold on that session.
 *
 * REST (all need the signed-in user; every id must be a session of the user, else 404):
 *  POST /api/v1/agent-controls/:sessionId/pause    body none
 *  POST /api/v1/agent-controls/:sessionId/stop     body ControlRequest
 *  POST /api/v1/agent-controls/:sessionId/kill     body ControlRequest
 *  POST /api/v1/agent-controls/:sessionId/resume   body none
 *      each answers ControlResult, whose one entry is that session (400 for a body that fails
 *      ControlRequestSchema, or a letFinish id other than that session)
 *  GET  /api/v1/agent-controls/preview?sessionId=<uuid>   the live dialog's data (ControlsPreview)
 *      for that session alone; with no sessionId, for all the user's sessions
 *  POST /api/v1/pause-all/pause    the running agents: Pause (PauseAllState.ts), no body
 *  POST /api/v1/pause-all/stop     all agents: Stop,  body ControlRequest
 *  POST /api/v1/pause-all/kill     all agents: Kill,  body ControlRequest
 *  POST /api/v1/pause-all/resume   releases every hold, the owner's and the agents', on every session of the user
 *      the four "all" routes answer PauseAllState (PauseAll.ts), also pushed as a `pauseAll`
 *      rowUpdated
 *
 * Live dialog, over the websocket (Socket.ts): `controlsWatch` names the target set, the server
 * answers with a `controlsPreview` at once and sends a fresh one to that connection whenever a
 * session in the set starts or ends a run, opens or closes a tool call, gains or loses a hold, or
 * holds or drops a message; `controlsUnwatch` stops them. One watch per connection; a new
 * `controlsWatch` replaces it. A client loads the first state over the GET above after a reconnect.
 * Clocks tick on the client from `startedAt` and `runStartedAt`.
 */

const SessionIdSchema = v.pipe(v.string(), v.uuid());
const count = v.pipe(v.number(), v.integer(), v.minValue(0));

export const controlVerbs = ['pause', 'stop', 'kill'] as const;

export const ControlVerbSchema = v.picklist(controlVerbs);

export type ControlVerb = v.InferOutput<typeof ControlVerbSchema>;

/*
 * The body of Stop and Kill: `letFinish` lists the sessions of the target set that are not
 * interrupted now; a per-agent verb's set is that one session, so it holds only that id. For Stop, a listed session is paused instead: its running tool call finishes,
 * then it is held. For Kill, a listed session's running tool call finishes and its output is kept,
 * then its step and unread messages are dropped. A listed session with no tool call open is
 * treated now. Absent or empty: nothing is excluded.
 */
export const ControlRequestSchema = v.object({
  letFinish: v.optional(v.pipe(v.array(SessionIdSchema), v.maxLength(1000))),
});

export type ControlRequest = v.InferOutput<typeof ControlRequestSchema>;

/*
 * Who holds a session (SessionView.hold; null while nothing holds it). owner: the owner's hold
 * stands, from his per-agent button or an "all" button; agentId: the agent whose pause_agent or
 * stop_agent set an agent's hold (null when no agent holds it, or when the hold is from before the
 * hub recorded who set it); stopped: the hold came from a Stop (the step was cut), not a Pause.
 */
export const SessionHoldSchema = v.object({
  owner: v.boolean(),
  agentId: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))),
  agentHold: v.boolean(),
  stopped: v.boolean(),
});

export type SessionHold = v.InferOutput<typeof SessionHoldSchema>;

// The tool call a session is running now (its main loop's oldest open one).
export const RunningToolCallSchema = v.object({
  id: v.string(),
  name: v.string(),
  // what the call is doing, as the transcript labels it (secrets scrubbed)
  label: v.string(),
  // ISO time the call started
  startedAt: v.string(),
});

export type RunningToolCall = v.InferOutput<typeof RunningToolCallSchema>;

/*
 * One session a verb would act on, with what is live about it:
 *  - state             running (a run is open and working), waiting (a run is open and blocked on
 *                      an answer or a wait), idle (no run open)
 *  - toolCall          the tool call it is running now; null when none is open
 *  - runStartedAt      ISO time its current stretch of work began; null when idle
 *  - unreadMessages    what Kill would drop: messages sent to it that its agent has not read, those
 *                      waiting behind a hold and those pushed into the open run
 *  - pendingReports    reports it owes up to its lead (0 or 1) that Kill would not send
 *  - hold              who holds it now; null when none
 */
export const ControlsSessionSchema = v.object({
  sessionId: SessionIdSchema,
  agentId: v.pipe(v.number(), v.integer()),
  parentSessionId: v.nullable(SessionIdSchema),
  state: v.picklist(['running', 'waiting', 'idle']),
  toolCall: v.nullable(RunningToolCallSchema),
  runStartedAt: v.nullable(v.string()),
  unreadMessages: count,
  pendingReports: count,
  hold: v.nullable(SessionHoldSchema),
});

export type ControlsSession = v.InferOutput<typeof ControlsSessionSchema>;

// The target set the dialog watches: every session of the user, or one session.
export const ControlsScopeSchema = v.variant('kind', [
  v.object({ kind: v.literal('all') }),
  v.object({ kind: v.literal('agent'), sessionId: SessionIdSchema }),
]);

export type ControlsScope = v.InferOutput<typeof ControlsScopeSchema>;

/*
 * The live dialog's data for a target set: every session of the set that is running, held, or has
 * something unread or owed, the target alone (agent), or every session by session start (all). `at` is the server's time when it was read, ISO text.
 */
export const ControlsPreviewSchema = v.object({
  scope: ControlsScopeSchema,
  at: v.string(),
  sessions: v.array(ControlsSessionSchema),
});

export type ControlsPreview = v.InferOutput<typeof ControlsPreviewSchema>;

/*
 * What a per-agent verb did, per session of its target set:
 *  applied   done now (held, interrupted or killed, or released for resume)
 *  deferred  waits for the running tool call to end (Pause, or a letFinish session), then happens
 *  unchanged nothing to do (already held with this hold; not held for a resume)
 *  held      resume only: the session stays held, because the owner's hold or an agent's remains
 */
export const controlOutcomes = ['applied', 'deferred', 'unchanged', 'held'] as const;

export const ControlResultSchema = v.object({
  verb: v.picklist([...controlVerbs, 'resume']),
  sessions: v.array(
    v.object({
      sessionId: SessionIdSchema,
      outcome: v.picklist(controlOutcomes),
    }),
  ),
});

export type ControlResult = v.InferOutput<typeof ControlResultSchema>;
