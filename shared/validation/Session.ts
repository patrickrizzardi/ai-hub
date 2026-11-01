import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { hubTools } from './Claude';
import { LineContextBlockSchema } from './ContextBreakdown';
import { RunOutcomeSchema } from './Run';

/*
 * What a session may do (migrations 37 and 39). work: whatever its agent's tools allow. consult: a
 * read-only consultant another agent asked through consult_agent, which runs only Read, Grep and
 * Glob in a project mounted read-only (a no-project asker's consultant gets its own empty
 * scratch folder, mounted the same way), and has no hub tools (server/modules/claude/modeHook.ts).
 * brief: a delegate dispatched along a delegate line whose back brief switch is on, writing its
 * back brief: only Read, Grep and Glob run (the same hook; its project stays writable and its hub
 * tools are served but refused) until its dispatcher approves, which turns it to work.
 * Set when the session starts and kept on every later run; the approval is the one change.
 */
export const sessionModes = ['work', 'consult', 'brief'] as const;

export const SessionModeSchema = v.picklist(sessionModes);

export type SessionMode = v.InferOutput<typeof SessionModeSchema>;

export const SessionSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  accountId: v.number(),
  // Who the session belongs to, the agent it runs and the one project it runs in (migration 17).
  // Null on sessions from before them, and agentId or projectId once that agent or project is
  // deleted; a session missing any of the three cannot be resumed, unless it is a noProject one.
  userId: v.nullable(v.number()),
  agentId: v.nullable(v.number()),
  projectId: v.nullable(v.number()),
  title: v.nullable(v.string()),
  // The session whose agent dispatched this one through the hub's dispatch tool (migration 23);
  // null for a session the user started, and once that session is deleted.
  parentSessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  // Context fill after the latest response: tokens in use, and the model's window size.
  contextTokens: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  contextWindow: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  // What the hub injected about the agent's org chart lines when the session started (migration
  // 36); an empty list for a session with none, and for every session from before it.
  lineContext: v.array(LineContextBlockSchema),
  // The hub tools the agent was granted when the session started (migration 38; by its org chart
  // lines, or by attaching, server/modules/org/reach.ts grantedHubTools); every turn of the session is served these. An empty list for a session with none.
  grantedHubTools: v.array(v.picklist(hubTools)),
  mode: SessionModeSchema,
  // Set while the session is paused (migration 43, server/modules/sessions/pause.ts). Never sent to
  // a client as it is: a view carries `pause`, read from it (SessionViewSchema below).
  paused: v.boolean(),
  // Set while the owner has handed the session to the session parentSessionId names (migration 44,
  // server/modules/sessions/handover.ts). Never sent to a client as it is: a view carries
  // `handedTo`, read from it (SessionViewSchema below).
  handedOver: v.boolean(),
  // True for a session its owner started with no project (migration 45): its projectId is null and
  // it runs in a scratch folder of its own, emptied for every run (server/modules/projects/
  // workspace.ts). False for every other session, an orphan included: a session whose projectId is
  // null because its project was deleted, which cannot be resumed.
  noProject: v.boolean(),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type SessionAttributes = v.InferOutput<typeof SessionSchema>;

export type SessionCreationAttributes = Optional<
  SessionAttributes,
  | 'userId'
  | 'agentId'
  | 'projectId'
  | 'title'
  | 'parentSessionId'
  | 'contextTokens'
  | 'contextWindow'
  | 'lineContext'
  | 'grantedHubTools'
  | 'mode'
  | 'paused'
  | 'handedOver'
  | 'noProject'
  | 'createdAt'
  | 'updatedAt'
>;

/*
 * What the sessions endpoints answer with: the row without its account and owner, plus what the
 * session is doing and how its last run ended, read from its runs (shared/validation/Run.ts):
 *
 *  - state        running  a run of the session is open and this hub process is running it
 *                 waiting  that run is blocked on something outside it: today only a
 *                          wait_for_agents call waiting on the agents it dispatched
 *                 idle     no run is open
 *                 After a hub restart nothing is waiting, and every run the restart cut off has
 *                 been closed as failed before the hub answers, so idle is then true.
 *                 A view is one consistent reading of state, lastOutcome, lastRunAt and runCount,
 *                 pushed or fetched: while a run is open the state is running or waiting and
 *                 runCount counts that run, and the first view that reads idle after a run ends
 *                 carries that run's outcome, lastRunAt and runCount, never idle beside the
 *                 previous run's outcome. A run that has just ended still reads running for the
 *                 moment its close takes to be recorded, and the row pushed when it is recorded
 *                 reads idle.
 *  - lastOutcome  how the session's most recent closed run ended; null before any has
 *  - lastRunAt    when the open run started, or else when the last run ended; null before any run
 *  - runCount     how many runs the session has had, the open one included
 *  - asking       true while this session has a question open that it asked its dispatcher
 *                 (ask_agent) and nobody has answered; false once it is answered or withdrawn.
 *                 Kept in process memory with the question, so false after a hub restart
 *  - pause        none     the session is not paused
 *                 pausing  it was paused while a run of it is open (state running or waiting): that
 *                          run carries on to its closing reply, its tool calls and any
 *                          wait_for_agents included, and the session holds after it
 *                 paused   it is paused and no run of it is open
 *                 While a session is pausing or paused nothing new reaches its agent: a message sent
 *                 to it (the owner's, a dispatcher's, the report of an agent it dispatched, a
 *                 question one asks it) and the hub's nudges are accepted and held in this hub
 *                 process, in the order they came. Resuming it starts one run with everything held,
 *                 or, when it is resumed while still pausing, hands what was held to the open run.
 *                 Read from the stored pause (migration 43) and whether a run is open, so a session
 *                 whose run closes while it is paused goes from pausing straight to paused. The
 *                 pause survives a hub restart; what was held does not
 *  - handedTo     the session the owner handed this one to (POST /sessions/:id/handover), while it
 *                 is handed over; null otherwise, a session an agent dispatched included. While it is
 *                 set it equals parentSessionId: the receiver is the session's dispatcher, reaches it
 *                 with its hub tools and gets its reports
 *  - mode         work, consult or brief (above). A brief session that is idle is waiting for its
 *                 dispatcher to approve its back brief
 *  - stale        true when something the session's system prompt was built from has been edited
 *                 since the session started: its agent's definition, the text of one of the
 *                 agent's ALWAYS rules (name or content), or the line of one of its runbooks (name
 *                 or description). The prompt is fixed when a session starts and every later run
 *                 replays it, so a stale session is still running on the old text; a new session
 *                 gets the edit. GLOB and RELEVANCE rules are sent as they are when triggered and
 *                 never make a session stale; neither does attaching or detaching an item, nor any
 *                 other change to the agent (model, tools, name). Judged on what the agent has now:
 *                 an item detached since the session started is not looked at
 *  - staleItems   the items behind stale, empty when it is false: the agent first, then rules, then
 *                 runbooks, each by name. `name` is the item's name now
 */
export const sessionStates = ['running', 'waiting', 'idle'] as const;

export const SessionStateSchema = v.picklist(sessionStates);

export type SessionState = v.InferOutput<typeof SessionStateSchema>;

export const sessionPauses = ['none', 'pausing', 'paused'] as const;

export const SessionPauseSchema = v.picklist(sessionPauses);

export type SessionPause = v.InferOutput<typeof SessionPauseSchema>;

const count = v.pipe(v.number(), v.integer(), v.minValue(0));

// One item a session's prompt was built from that has been edited since it started (stale above).
export const StaleItemSchema = v.object({
  kind: v.picklist(['rule', 'runbook', 'agent']),
  id: v.number(),
  name: v.string(),
});

export type StaleItem = v.InferOutput<typeof StaleItemSchema>;

// Times as ISO text, as they arrive in JSON.
export const SessionViewSchema = v.object({
  ...v.omit(SessionSchema, [
    'accountId',
    'userId',
    'lineContext',
    'grantedHubTools',
    'paused',
    'handedOver',
    'createdAt',
    'updatedAt',
  ]).entries,
  createdAt: v.string(),
  updatedAt: v.string(),
  state: SessionStateSchema,
  pause: SessionPauseSchema,
  handedTo: v.nullable(v.pipe(v.string(), v.uuid())),
  lastOutcome: v.nullable(RunOutcomeSchema),
  lastRunAt: v.nullable(v.string()),
  runCount: count,
  asking: v.boolean(),
  stale: v.boolean(),
  staleItems: v.array(StaleItemSchema),
});

export type SessionView = v.InferOutput<typeof SessionViewSchema>;

/*
 * GET /api/v1/sessions?topLevel=true: only the sessions no agent dispatched: those with no parent,
 * and those the owner handed over (handedTo set), which stay in the owner's own list. Absent or
 * false lists every session.
 */
export const SessionsQuerySchema = v.object({
  topLevel: v.optional(v.picklist(['true', 'false'], 'topLevel must be true or false')),
});

/*
 * One session of GET /api/v1/sessions/:id/tree, the session and everything below it: its view plus
 * what it cost, in millionths of a dollar summed from its usage rows. ownCostMicros is the
 * session's own spend; subtreeCostMicros adds every session below it, so a dispatcher's card can
 * show what its whole team spent. The same entry is the row of a session's rowUpdated push
 * (RowUpdated.ts), equal to the one this route answers for that session; those two are the only
 * places a child's spend is added to its dispatcher's.
 */
export const SessionTreeEntrySchema = v.object({
  ...SessionViewSchema.entries,
  ownCostMicros: count,
  subtreeCostMicros: count,
});

export type SessionTreeEntry = v.InferOutput<typeof SessionTreeEntrySchema>;

/*
 * Handing a session the owner started to one of their agents' sessions above it in the org chart
 * (server/modules/sessions/handover.ts):
 *
 *  POST   /api/v1/sessions/:id/handover            HandoverBody, answers the session's SessionView
 *  DELETE /api/v1/sessions/:id/handover            takes it back, answers the SessionView
 *  GET    /api/v1/sessions/:id/handover-receivers  HandoverReceivers, the sessions it may go to now
 *
 * The note is what the receiving agent is told, and all it is told, of the session's history: it is
 * required, trimmed, and as long as a message to an agent may be.
 */
export const HandoverBodySchema = v.object({
  toSessionId: v.pipe(v.string(), v.uuid('toSessionId must be a session id')),
  note: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty('A hand-over needs a note'),
    v.maxLength(100_000, 'The note is too long'),
  ),
});

export type HandoverBody = v.InferOutput<typeof HandoverBodySchema>;

export const HandoverReceiverSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  title: v.nullable(v.string()),
  agentId: v.number(),
  agentName: v.string(),
  state: SessionStateSchema,
});

export type HandoverReceiver = v.InferOutput<typeof HandoverReceiverSchema>;

// Newest activity first.
export const HandoverReceiversSchema = v.object({
  receivers: v.array(HandoverReceiverSchema),
});

export type HandoverReceivers = v.InferOutput<typeof HandoverReceiversSchema>;
