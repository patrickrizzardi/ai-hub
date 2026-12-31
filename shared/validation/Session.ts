import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { SessionHoldSchema } from './AgentControls';
import { hubTools } from './Claude';
import { LineContextBlockSchema } from './ContextBreakdown';
import { RunOutcomeSchema } from './Run';

/*
 * One item of the library an agent was told of: `key` names it (agent, rule:<id>, runbook:<id>,
 * line:<kind>, note:<id>), `kind` says what it is, `name` is what the owner calls it, and `hash` is a SHA-256 of
 * its name and the text sent, so the record says when an item changed without keeping its text.
 */
export const LibraryItemSchema = v.object({
  key: v.string(),
  kind: v.picklist(['agent', 'rule', 'runbook', 'line', 'note']),
  name: v.string(),
  hash: v.string(),
});

export type LibraryItem = v.InferOutput<typeof LibraryItemSchema>;

/*
 * What a session may do (migrations 37 and 39). work: whatever its agent's tools allow. consult: a
 * read-only consultant another agent asked through consult_agent, which runs only Read, Grep and
 * Glob in a project mounted read-only (a no-project asker's consultant gets its own empty
 * scratch folder, mounted the same way), and has no hub tools (server/modules/claude/modeHook.ts).
 * brief: a delegate dispatched along a delegate line whose back brief switch is on, writing its
 * back brief: only Read, Grep and Glob run (the same hook; its worktree or scratch folder stays
 * writable, its project's shared folder is read-only as every session's is, and its hub tools are
 * served but refused) until its dispatcher approves, which turns it to work.
 * Set when the session starts and kept on every later run; the approval is the one change.
 */
export const sessionModes = ['work', 'consult', 'brief', 'observe'] as const;

export const SessionModeSchema = v.picklist(sessionModes);

export type SessionMode = v.InferOutput<typeof SessionModeSchema>;

export const SessionSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  // The Claude account the session's latest turn ran on. Each turn works its account out afresh
  // as it starts (server/modules/sessions/account.ts) and writes it here, so this changes when a
  // pin, a project's account or the default does; each usage row carries the account it was
  // billed to.
  accountId: v.number(),
  // The account the owner pinned the session to (migration 70): it and every session below it run
  // on it, whatever their projects. Null follows the nearest pin above, else the project's account,
  // else the default.
  pinnedAccountId: v.nullable(v.number()),
  // Who the session belongs to, the agent it runs and the one project it runs in (migration 17).
  // The project is the one the session started in until its own agent, given the change_project
  // hub tool, moves it to another project attached to that agent or to no project; the next turn
  // starts in the project named here. Null on sessions from before them, and agentId or projectId once that agent or project is
  // deleted; a session missing any of the three cannot be resumed, unless it is a noProject one.
  userId: v.nullable(v.number()),
  agentId: v.nullable(v.number()),
  projectId: v.nullable(v.number()),
  title: v.nullable(v.string()),
  // The session whose agent dispatched this one through the hub's dispatch tool (migration 23);
  // null for a session the user started, and once that session is deleted.
  parentSessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  // The card dispatch_agent's taskId sent this session for (migration 116): the one card the board
  // shows it besides its agent's own (server/modules/board/visibility.ts). Never sent to a client
  // (SessionViewSchema below leaves it out); null for every other session.
  sentForTaskId: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))),
  // Context fill after the latest response: tokens in use, and the model's window size.
  contextTokens: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  contextWindow: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  // What the hub last told the agent of its org chart lines (migration 36): the blocks it started
  // with, replaced whenever a message finds the chart's text changed (server/modules/sessions/
  // libraryDelivery.ts); an empty list for a session with none, and for every session from before it.
  lineContext: v.array(LineContextBlockSchema),
  // The hub tools the agent was last served (migration 38; by its org chart lines, or by attaching,
  // server/modules/org/reach.ts grantedHubTools): worked out again at every message, and stored
  // when it changed. An empty list for a session with none.
  grantedHubTools: v.array(v.picklist(hubTools)),
  // What the agent was last told of its library (migration 58): its definition, ALWAYS rules,
  // runbook lines and org chart text, each by a hash of the text sent
  // (server/modules/claude/context/libraryNote.ts). A message compares the library as it stands with
  // this and carries what differs. Null for a session from before the migration, until its next
  // message stores the library as it stands then.
  deliveredLibrary: v.nullable(v.array(LibraryItemSchema)),
  mode: SessionModeSchema,
  // Set while the session is paused (migration 43, server/modules/sessions/pause.ts). Never sent to
  // a client as it is: a view carries `pause`, read from it (SessionViewSchema below).
  paused: v.boolean(),
  // The session whose pause_agent cascade holds this one (migration 119,
  // server/modules/sessions/pause.ts); null while it is paused on its own and while it is not paused.
  // Never sent to a client.
  pausedBy: v.nullable(v.pipe(v.string(), v.uuid())),
  // Who holds the session (migration 126, server/modules/sessions/pause.ts); never sent to a client
  // as they are: a view carries `hold` (SessionViewSchema below). `paused` is true while either
  // hold stands.
  ownerHold: v.boolean(),
  agentHold: v.boolean(),
  pausedByAgentId: v.nullable(v.pipe(v.number(), v.integer())),
  holdStopped: v.boolean(),
  // Set while the owner has handed the session to the session parentSessionId names (migration 44,
  // server/modules/sessions/handover.ts). Never sent to a client as it is: a view carries
  // `handedTo`, read from it (SessionViewSchema below).
  handedOver: v.boolean(),
  // True for a session with no project (migration 45), started that way or moved there by its agent
  // (change_project): its projectId is null and it runs in a scratch folder of its own, emptied for
  // every run (server/modules/projects/workspace.ts). False for every other session, an orphan included: a session whose projectId is
  // null because its project was deleted, which cannot be resumed.
  noProject: v.boolean(),
  // True while the owner has set the session aside (migration 60, PATCH /sessions/:id): the Sessions
  // list keeps it out of every filter but Retired. Nothing else changes: it keeps running and
  // reporting, and the next message sent to it clears the flag.
  retired: v.boolean(),
  // The session that took over from this one when it was handed off (migration 117,
  // server/modules/sessions/handOff.ts); the old session is retired and a wait or message to it is
  // answered "handed off to <this id>". Null for every other session.
  replacedBySessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  // The session a replacement dispatch took over from (migration 134,
  // server/modules/sessions/dispatch.ts), which a later hand-off reads to carry its conversation
  // too. Null for every other session. Never sent to a client (SessionViewSchema below leaves it out).
  replacesSessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  // The text of the dispatch_agent call that started the session, exactly as given; a hand-off
  // copies it to the successor, whose first message carries it (migration 128,
  // server/modules/sessions/handOff.ts). Null for a session the owner started and for rows from
  // before the migration. Never sent to a client (SessionViewSchema below leaves it out).
  originalBrief: v.nullable(v.string()),
  // When the hub first nudged the session's agent because its context had grown large (migration
  // 61, server/modules/claude/execute.ts); null until it has. Never sent to a client
  // (SessionViewSchema below leaves it out).
  contextNudgedAt: v.nullable(v.date()),
  contextNudgedLevel: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type SessionAttributes = v.InferOutput<typeof SessionSchema>;

export type SessionCreationAttributes = Optional<
  SessionAttributes,
  | 'pinnedAccountId'
  | 'userId'
  | 'agentId'
  | 'projectId'
  | 'title'
  | 'parentSessionId'
  | 'sentForTaskId'
  | 'contextTokens'
  | 'contextWindow'
  | 'lineContext'
  | 'grantedHubTools'
  | 'deliveredLibrary'
  | 'mode'
  | 'paused'
  | 'pausedBy'
  | 'ownerHold'
  | 'agentHold'
  | 'pausedByAgentId'
  | 'holdStopped'
  | 'handedOver'
  | 'noProject'
  | 'retired'
  | 'replacedBySessionId'
  | 'replacesSessionId'
  | 'originalBrief'
  | 'contextNudgedAt'
  | 'contextNudgedLevel'
  | 'createdAt'
  | 'updatedAt'
>;

/*
 * What the sessions endpoints answer with: the row without its owner and stored account (the
 * account below is the one the next turn runs on, which may differ from the last turn's), plus what the
 * session is doing and how its last run ended, read from its runs (shared/validation/Run.ts):
 *
 *  - state        running  a run of the session is open and this hub process is running it
 *                 waiting  that run is blocked on something outside it: a wait_for_agents call
 *                          waiting on the agents it dispatched, an ask_agent call waiting for its
 *                          dispatcher, a wait_for_checks call waiting for CI, or an
 *                          ask_user_question call waiting for the owner (askingOwner)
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
 *  - askingOwner  true while the session's run is blocked on a question it asked the owner
 *                 (ask_user_question, SessionQuestion.ts); state is then waiting. Read with state,
 *                 so the two never disagree within one row; false after a hub restart, which closes
 *                 every open question as ended
 *  - pause       none     the session is not paused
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
 *  - openToolName the tool call a pausing session is waiting on, by name (a hub tool without its
 *                 mcp__hub__ prefix), read from the hub's open calls and pushed as they change while
 *                 the session is pausing; null when the session is not pausing or no call is open.
 *                 It lets the header say what a pausing session waits for on a page loaded after the
 *                 call began, which has no live event of it
 *  - hold        who holds the session (AgentControls.ts SessionHold): the owner, an agent
 *                 (agentId), or both; whether a Stop set it. null while `pause` is none, and always
 *                 for a retired session: retiring a session clears its hold
 *  - handedTo     the session the owner handed this one to (POST /sessions/:id/handover), while it
 *                 is handed over; null otherwise, a session an agent dispatched included. While it is
 *                 set it equals parentSessionId: the receiver is the session's dispatcher, reaches it
 *                 with its hub tools and gets its reports
 *  - dispatched   true when an agent dispatched the session (dispatch_agent or a consult: its row
 *                 keeps the brief as originalBrief), also once its dispatcher's row is deleted and
 *                 parentSessionId is null; a hand-off successor of a dispatched session is one too.
 *                 The owner's own list never holds one (topLevel leaves it out)
 *  - verifiesTaskId  the card this session verifies, when it is a verifier the hub launched for one
 *                 (board/verify.ts, a taskVerifications row); null for every other session. It is
 *                 not one the owner started: topLevel leaves it out. Its parent is the session that
 *                 leads the card (the dispatcher of the session that finished it, else that session),
 *                 so the agent tree lists it and every hold and kill from above reaches it; no report
 *                 goes to that parent, the hub collects the verdict
 *  - observes     the session an observer session watches (its observerSessions row's
 *                 rootSessionId), which the lists draw it under; null for every other session.
 *                 Not a parent link: an observer has no dispatcher, never reports to the session
 *                 it watches and is no part of its dispatch tree. It is not one the owner started:
 *                 topLevel leaves it out
 *  - hubVerifier  the lens of a verifier session the hub launched for a card ({ lens }), which the
 *                 agent tree names it by; null for every other session
 *  - mode         work, consult or brief (above). A brief session that is idle is waiting for its
 *                 dispatcher to approve its back brief
 *  - accountId    the Claude account the session's next turn runs on, worked out the way a turn
 *                 works it out as it starts (server/modules/sessions/account.ts); null only for a
 *                 user with no account. A turn already running keeps the account it started on
 *  - accountName  that account's name; null with it
 *  - pinnedAccountId  the account the owner pinned this session to (PATCH /sessions/:id/account);
 *                 null when it has no pin of its own
 *  - accountSource    why accountId is that account:
 *                 pinned     this session's own pin
 *                 inherited  the pin of the nearest session above it (its dispatcher, consulter or
 *                            the session it was handed to, and up), which beats any project's
 *                 project    no pin above it: the account assigned to the session's project
 *                 default    no pin and no project account: the user's default account
 *                 A change to any of these (a pin, a project's account, which account is the
 *                 default, an account deleted) pushes the fresh view of every session it moves
 *
 * A session's library (its agent's definition, ALWAYS rules, runbook lines and org chart text) is
 * never out of date: the CLI replays the system prompt a session started with, so each message the
 * hub hands the session carries what changed since the last one as a trailing <library-update> block
 * (server/modules/sessions/libraryDelivery.ts), and the agent follows it over the older text. An edit
 * reaches a session on the next message it receives, not before; its tool list is read again for
 * every turn and its hub tools are worked out again with each message.
 */
export const sessionStates = ['running', 'waiting', 'idle'] as const;

export const SessionStateSchema = v.picklist(sessionStates);

export type SessionState = v.InferOutput<typeof SessionStateSchema>;

export const sessionPauses = ['none', 'pausing', 'paused'] as const;

export const SessionPauseSchema = v.picklist(sessionPauses);

export type SessionPause = v.InferOutput<typeof SessionPauseSchema>;

const count = v.pipe(v.number(), v.integer(), v.minValue(0));

// Why a session runs on the account it does (SessionViewSchema's accountSource).
export const accountSources = ['pinned', 'inherited', 'project', 'default'] as const;

export type AccountSource = (typeof accountSources)[number];

// Times as ISO text, as they arrive in JSON.
export const SessionViewSchema = v.object({
  ...v.omit(SessionSchema, [
    'accountId',
    'userId',
    'lineContext',
    'grantedHubTools',
    'deliveredLibrary',
    'sentForTaskId',
    'paused',
    'pausedBy',
    'ownerHold',
    'agentHold',
    'pausedByAgentId',
    'holdStopped',
    'handedOver',
    'replacesSessionId',
    'originalBrief',
    'contextNudgedAt',
    'contextNudgedLevel',
    'createdAt',
    'updatedAt',
  ]).entries,
  createdAt: v.string(),
  updatedAt: v.string(),
  state: SessionStateSchema,
  pause: SessionPauseSchema,
  openToolName: v.nullable(v.string()),
  hold: v.nullable(SessionHoldSchema),
  handedTo: v.nullable(v.pipe(v.string(), v.uuid())),
  dispatched: v.boolean(),
  verifiesTaskId: v.nullable(v.number()),
  observes: v.nullable(v.pipe(v.string(), v.uuid())),
  hubVerifier: v.nullable(v.object({ lens: v.string() })),
  lastOutcome: v.nullable(RunOutcomeSchema),
  lastRunAt: v.nullable(v.string()),
  runCount: count,
  asking: v.boolean(),
  askingOwner: v.boolean(),
  agentsRunning: count,
  active: v.boolean(),
  accountId: v.nullable(v.number()),
  accountName: v.nullable(v.string()),
  accountSource: v.picklist(accountSources),
});

export type SessionView = v.InferOutput<typeof SessionViewSchema>;

/*
 * PATCH /api/v1/sessions/:id/account, answering the session's SessionView: `accountId` pins the
 * session, and every session below it that has no pin of its own, to one of the caller's accounts;
 * null takes the pin off, so the session follows the pins above it, its project and the default
 * again. The session and the account must both be the caller's (another user's is a 404, the same
 * as one that does not exist). An account with no token can be pinned: the next turn then fails
 * with the message that says to add the token in Settings › Secrets. A turn already running is not
 * moved; the next one starts on the new account.
 */
export const SessionAccountBodySchema = v.strictObject({
  accountId: v.nullable(
    v.pipe(
      v.number('accountId must be an account id or null'),
      v.safeInteger('accountId must be an account id or null'),
      v.minValue(1, 'accountId must be an account id or null'),
    ),
  ),
});

export type SessionAccountBody = v.InferOutput<typeof SessionAccountBodySchema>;

/*
 * GET /api/v1/sessions. No query is a 400: the whole list is not served. Each read is its own mode,
 * so a mix is a 400 too:
 *
 *  - ?topLevel=true: only the sessions the owner started: those with no parent, and those the
 *    owner handed over (handedTo set), which stay in the owner's own list. A verifier session
 *    (verifiesTaskId set) has a parent now, but the hub started it, so it is left out, and so is an
 *    observer session (observes set), which the lists draw under the session it watches. Combines
 *    with `limit`.
 *  - ?roots=true: the sessions with no parent and those the owner handed over, a verifier or an
 *    observer session among them (the picker lists of the artifact viewer and of Send lesson).
 *    Combines with `limit`.
 *  - ?limit=N: the N newest by updatedAt, 1 to 200, with or without topLevel or roots.
 *  - ?ids=a,b,c: those sessions' views, at most 100 ids; an id that is not the caller's or not a
 *    uuid is left out, as a missing one. With ancestors=true, every session above them (the parent
 *    links, up to the top) comes too.
 *  - ?projectLeads=N: the project's leads, newest activity first: every session in project N, a
 *    verifier session left out, with no session of project N anywhere above it (isProjectLead in
 *    shared/utils/sessionList.ts), retired ones included.
 *  - ?running=true: what the Running view draws: the sessions with a run open, a question open, or
 *    a run that ended in the last `sinceMinutes` (1 to 1440, default 30), each with its ancestors,
 *    the project trees of the leads among them (a lead and the same-project and no-project
 *    sessions below it), and one no-project child of each no-project session among them, which
 *    makes it a chief. More than 3,000 rows answers the 3,000 that matter most (the running
 *    sessions and their ancestors first, then the newest of the trees) with the header
 *    X-Sessions-Truncated: true, and the server logs a warning; the body stays an array.
 */
const SESSIONS_IDS_MAX = 100;
const SESSIONS_LIMIT_MAX = 200;
export const SESSIONS_RUNNING_ROWS_MAX = 3_000;
export const SESSIONS_SINCE_MINUTES_DEFAULT = 30;
const SESSIONS_SINCE_MINUTES_MAX = 1_440;

const sinceMinutesMessage = `sinceMinutes must be a whole number from 1 to ${SESSIONS_SINCE_MINUTES_MAX}`;
const projectLeadsMessage = 'projectLeads must be a project id';
const limitMessage = `limit must be a whole number from 1 to ${SESSIONS_LIMIT_MAX}`;

const IdsSchema = v.optional(
  v.pipe(
    v.string(),
    v.transform((text) => text.split(',').filter((id) => id !== '')),
    v.maxLength(SESSIONS_IDS_MAX, `ids holds at most ${SESSIONS_IDS_MAX} ids per call`),
  ),
);

export const SessionsQuerySchema = v.pipe(
  v.object({
    topLevel: v.optional(v.picklist(['true', 'false'], 'topLevel must be true or false')),
    roots: v.optional(v.picklist(['true', 'false'], 'roots must be true or false')),
    projectLeads: v.optional(
      v.pipe(
        v.string(),
        v.regex(/^\d+$/, projectLeadsMessage),
        v.transform(Number),
        v.safeInteger(projectLeadsMessage),
        v.minValue(1, projectLeadsMessage),
      ),
    ),
    ids: IdsSchema,
    ancestors: v.optional(v.picklist(['true', 'false'], 'ancestors must be true or false')),
    running: v.optional(v.picklist(['true', 'false'], 'running must be true or false')),
    sinceMinutes: v.optional(
      v.pipe(
        v.string(),
        v.regex(/^\d+$/, sinceMinutesMessage),
        v.transform(Number),
        v.minValue(1, sinceMinutesMessage),
        v.maxValue(SESSIONS_SINCE_MINUTES_MAX, sinceMinutesMessage),
      ),
    ),
    limit: v.optional(
      v.pipe(
        v.string(),
        v.regex(/^\d+$/, limitMessage),
        v.transform(Number),
        v.minValue(1, limitMessage),
        v.maxValue(SESSIONS_LIMIT_MAX, limitMessage),
      ),
    ),
  }),
  v.check(
    (query) =>
      [
        query.ids !== undefined,
        query.running === 'true',
        query.projectLeads !== undefined,
        query.topLevel === 'true' || query.roots === 'true' || query.limit !== undefined,
      ].filter(Boolean).length === 1,
    'send exactly one read: ids, running=true, projectLeads, or topLevel=true, roots=true or limit',
  ),
  v.check(
    (query) => query.topLevel !== 'true' || query.roots !== 'true',
    'topLevel and roots are separate reads: send one of them',
  ),
  v.check(
    (query) => query.ancestors === undefined || query.ids !== undefined,
    'ancestors goes with ids',
  ),
  v.check(
    (query) => query.sinceMinutes === undefined || query.running === 'true',
    'sinceMinutes goes with running=true',
  ),
);

export type SessionsQuery = v.InferOutput<typeof SessionsQuerySchema>;

/*
 * One observer of a session tree (the Agents panel's observer strip): the seat that watches the tree
 * through observe lines of the org chart, and the one session it looks from now. Observer sessions
 * have no parent, so a tree never holds them: they come on the entry of the tree's top session
 * (SessionTreeEntry.observers).
 *
 *  - sessionId         the observer's current session for this tree; a rollover (a fresh session
 *                      when the old one grew large) changes it, and the entry is pushed again
 *  - agentId, agentName  the observing agent; the list is in name order
 *  - watches           the agentIds the observer's seat watches through observe lines, in name order;
 *                      a session of one of these agents in the tree is one it looks at
 *  - state             running or waiting while it is looking, idle between looks
 *  - pause, hold       as on a session view (SessionView): paused by the owner or an agent
 *  - lastOutcome       how its last look (run) ended; 'failed' is a look that failed
 *  - lastRunAt         when the open look started, else when the last one ended; null before any
 *  - suggestions       the suggestions it has made on this tree, across all its sessions for it
 *  - earlierSuggestions  of those, the ones made before the current session started (by the
 *                      session it rolled over from)
 */
export const ObserverViewSchema = v.object({
  sessionId: v.pipe(v.string(), v.uuid()),
  agentId: v.number(),
  agentName: v.string(),
  watches: v.array(v.number()),
  state: SessionStateSchema,
  pause: SessionPauseSchema,
  hold: v.nullable(SessionHoldSchema),
  lastOutcome: v.nullable(RunOutcomeSchema),
  lastRunAt: v.nullable(v.string()),
  suggestions: count,
  earlierSuggestions: count,
});

export type ObserverView = v.InferOutput<typeof ObserverViewSchema>;

/*
 * One session of GET /api/v1/sessions/:id/tree, the session and everything below it: its view plus
 * what it cost, in millionths of a dollar summed from its usage rows. ownCostMicros is the
 * session's own spend; subtreeCostMicros adds every session below it, so a dispatcher's card can
 * show what its whole team spent. The same entry is the row of a session's rowUpdated push
 * (RowUpdated.ts), equal to the one this route answers for that session; those two are the only
 * places a child's spend is added to its dispatcher's.
 *
 * Two fields are about observers (migration 162, modules/observers):
 *  - suggestionsReceived  how many suggestions observers have sent this session
 *    (observerSuggestions rows aimed at it)
 *  - observers            the observers watching this session's tree, on the tree's top session
 *    only: one the owner started or handed over, not a verifier, not an observer itself, and not
 *    handed off (the session that took over carries them). Empty on every other session, and on a
 *    top session nobody observes. The entry is pushed again whenever an observer starts or rolls
 *    over, looks or stops looking, is paused or resumed, or makes a suggestion
 */
export const SessionTreeEntrySchema = v.object({
  ...SessionViewSchema.entries,
  ownCostMicros: count,
  subtreeCostMicros: count,
  suggestionsReceived: count,
  observers: v.array(ObserverViewSchema),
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

/*
 * PATCH /api/v1/sessions/:id, the owner's edit of their own session, answering the session's view.
 * `title` renames it (trimmed, 1 to 200 characters; later turns run under the new name) and
 * `retired` sets it aside or brings it back. A field left out stays as it is, and a body with
 * neither is refused. Neither touches updatedAt, which stays the session's last activity.
 * `retired: true` also retires every session below it (the agents it dispatched, at any depth) in
 * the same write, and is refused with 409 and a message naming each running one (title, agent
 * name, session id) when any session below it has a run going, retiring nothing. `retired: false`
 * brings back only that session.
 */
export const SESSION_TITLE_MAX = 200;

export const SessionEditBodySchema = v.pipe(
  v.strictObject({
    title: v.optional(
      v.pipe(
        v.string(),
        v.trim(),
        v.nonEmpty('A session needs a name'),
        v.maxLength(SESSION_TITLE_MAX, `The name is longer than ${SESSION_TITLE_MAX} characters`),
      ),
    ),
    retired: v.optional(v.boolean('retired must be true or false')),
    agentId: v.optional(v.pipe(v.number('agentId must be a number'), v.integer(), v.minValue(1))),
  }),
  v.check(
    (body) => body.title !== undefined || body.retired !== undefined || body.agentId !== undefined,
    'Send a title, retired, an agentId, or a mix',
  ),
  v.check(
    (body) => body.agentId === undefined || body.retired === false,
    'An agentId goes with retired: false',
  ),
);

export type SessionEditBody = v.InferOutput<typeof SessionEditBodySchema>;

export const SessionBulkRetireBodySchema = v.strictObject({
  ids: v.pipe(
    v.array(v.pipe(v.string('ids must be strings'), v.uuid('ids must be session ids'))),
    v.minLength(1, 'Send at least one session id'),
  ),
  retired: v.boolean('retired must be true or false'),
});

export const SessionBulkRetireResultSchema = v.object({
  changed: v.array(SessionViewSchema),
  refused: v.array(v.object({ sessionId: v.string(), reason: v.string() })),
});

export type SessionBulkRetireResult = v.InferOutput<typeof SessionBulkRetireResultSchema>;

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
