import type { GitOps } from './gitOps';
import type {
  BlockedBy,
  Claim,
  TaskCreate,
  TaskFields,
  TaskStatus,
  TaskTodoView,
  TaskView,
} from '../../../../shared/validation/Board';
import type { AarItemKind } from '../../../../shared/validation/Aar';
import type { HubToolName } from '../../../../shared/validation/Claude';
import type { HubSuggestionView } from '../../../../shared/validation/HubSuggestion';
import type { LessonView } from '../../../../shared/validation/Lesson';
import type { PlanSessionView, PlanStep } from '../../../../shared/validation/PlanSession';
import type { Revised } from '../../planning/revise';
import type { Handoff } from '../../sessions/replacementHandoff';
import type { AgentBoard, AgentTaskDetail, BoardFilter } from '../../board/agentReads';
import type { AarOps } from './aarOps';
import type { PlanEditOps } from './planEditOps';
import type { PlanReadOps } from './planReadOps';
import type { SchedulerOps } from './schedulerOps';
import type { ReconOps } from './reconOps';
import type { SshOps } from './sshOps';
import type { ToolchainOps } from './toolchainOps';
import type { ExecutionOps } from './executionOps';
import type { ArtifactOps } from './artifactOps';
import type { ApiDriveOps } from './apiDriveOps';
import type { BrowserOps } from './browserOps';
import type { LibraryChangeOps } from './libraryChangeOps';
import type { NoteCleanupOps, NoteOps } from './noteOps';
import type { OwnerQuestionOps } from './ownerQuestionOps';
import type { StepperOps } from './stepperOps';
import type { TodoChanges } from '../../board/todos';
import type { ProjectServices, StartResult } from '../../services/projectTools';
import type { OrgLineKind } from '../../../../shared/validation/Org';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import type { RunErrorKind, RunOutcome } from '../../../../shared/validation/Run';
import type { SessionPause } from '../../../../shared/validation/Session';
import type { SessionFile } from '../../../../shared/validation/SessionFile';
import type { SessionImage } from '../../../../shared/validation/SessionImage';
import type { TurnTokens } from '../usage';
import type { CreatedHeld, PauseOutcome, ResumeOutcome } from './pauseOutcome';
import type { LibraryMcpServerEntry } from './libraryMcp';
import type { HolderQuery, HoldersAnswer } from '../../../../shared/validation/Holders';

export type { PausedBelow, PauseOutcome, ResumedBelow, ResumeOutcome } from './pauseOutcome';

/*
 * What the hub tools need from the rest of the hub, and the shapes they answer with. The tools live
 * in the claude module and the sessions module implements these operations (sessions/hubOps.ts),
 * handing them in already bound to the calling session, so this folder imports nothing from
 * sessions and the caller's identity is fixed before the model can say anything.
 *
 * Every operation is scoped to the caller's user, and a session the caller may not address answers
 * the same "not found" as one that does not exist. A refusal the agent should read is thrown as a
 * HubToolError, whose message is written to be shown to it; any other error reaches the agent as a
 * fixed text and is logged.
 */

// The session an agent runs in when it calls a hub tool. Fixed per run, never from the model.
export interface HubCaller {
  userId: number;
  sessionId: string;
}

export type { SshAnswer, SshFetchAnswer, SshRequestAnswer } from './sshOps';

// Where forward_image sends an image: the session that dispatched the caller, or the owner's main
// chat, the top of the caller's chain of dispatchers.
export type ForwardTarget = 'dispatcher' | 'owner';

// What forward_image did: the session the image went to, its agent's name, and the id the image
// has there (the copy's, not the original's).
export interface ForwardedImage {
  to: ForwardTarget;
  sessionId: string;
  agentName: string;
  imageId: string;
}

// What forward_file did: as ForwardedImage, for a file.
export interface ForwardedFile {
  to: ForwardTarget;
  sessionId: string;
  agentName: string;
  fileId: string;
}

export class HubToolError extends Error {
  override readonly name = 'HubToolError';
}

// approve: true approves the back brief of a session in brief mode (sessions/hubOps.ts); text may
// then be empty. Without it, a message to a session in brief mode is an addendum to its task.
// A new agent with projectId null has no project: it runs in a scratch folder (sessions/dispatch.ts).
// A new agent with `worktree` starts in a git worktree of its own on that branch (dispatch.ts).
export type DispatchRequest =
  | {
      agentId: number;
      projectId: number | null;
      text: string;
      worktree?: { branch: string; base?: string | undefined };
      // takes over the worktree of this session of the caller's, in the same project (sessions/worktreeHandoff.ts)
      replacesSessionId?: string;
      // the card the new agent is sent for: it sees that one card (board/visibility.ts)
      taskId: number;
      // what the replaced session left, required with replacesSessionId (sessions/replacementHandoff.ts)
      handoff?: Handoff;
      statedBrief?: string;
      // ids of attachments of the caller's own session to pass on with the first message
      // (images/pass.ts)
      attachmentIds?: Array<string>;
    }
  | {
      sessionId: string;
      text: string;
      interrupt: boolean;
      approve: boolean;
      // as above, with the message to the session
      attachmentIds?: Array<string>;
    };

// A question for a new consultant of a definition, or a follow-up to one the caller asked before.
// Either may pass images and files of the caller's own session on with the question (images/pass.ts).
export type ConsultRequest =
  | { agentId: number; text: string; attachmentIds?: Array<string> }
  | { sessionId: string; text: string; attachmentIds?: Array<string> };

/*
 * How a session's work ended, measured by the hub over everything it did since its last report:
 * one run, or several when messages it had not read yet started another run after the first.
 * `ended` is how the last run ended: on its own (finished), with an error (failed), cancelled by a
 * stop (stopped), cut short by an interrupt whose new message never started a run (interrupted),
 * or stopped by the hub because it went silent with no tool call running (stalled,
 * claude/runWatch.ts). `interruptions` counts the runs an interrupt cut short on the way. A failed
 * or stalled run also says why: `errorKind` and, for a failed one, `error` (reportText prints both).
 *
 * `context` is the hub's note on the session's context size, for every path that hands a report to
 * a dispatcher (reportText): present when the context after the last run is at or over the
 * context nudge setting, or a context nudge reached the model in that run; null otherwise, and
 * always when the setting is 0 or the last run left no reading.
 */
export interface ReportContext {
  // the context after the last run's last model step, and the model's window
  tokens: number;
  window: number;
  // the hub's context nudge reached the model in the last run, so its reply is likely the checklist
  // the nudge asked for and not the answer to the task
  nudged: boolean;
}

export interface AgentReport {
  sessionId: string;
  // how the last run ended, the same as its row in the runs table says
  ended: RunOutcome;
  interruptions: number;
  // the closing reply of every run since the session last settled, in order, each with the answer
  // to a late message it ran after its result; one reply as it is, several as "Reply i of n:" parts
  // (sessions/runLog.ts joinReplies); empty when none wrote one
  reply: string;
  // why the last run failed, when it did: the classifier's short reason (claude/runError.ts)
  error: string | null;
  // the class of the failure (runErrorKinds): set when the last run failed or stalled
  errorKind: RunErrorKind | null;
  // wall clock from the first run's start to the end of the last
  runMs: number;
  tokens: TurnTokens;
  // the last run was a back brief (mode brief): the session waits for its dispatcher's approval
  backBrief: boolean;
  context: ReportContext | null;
}

export type WaitEntry =
  | { sessionId: string; state: 'finished'; report: AgentReport }
  // `held`: the session itself is held (paused or stopped) by that party, so it runs nothing more
  // until resumed
  | { sessionId: string; state: 'running'; runMs: number; held?: 'owner' | 'lead' }
  // not running, and its last result has already reached the dispatcher; `below` is set for a
  // session below the caller's own delegates, whose result went to its own dispatcher, not the caller.
  // `held`: it is also paused or stopped by that party, so a result it still owes comes only after a
  // resume (a hold cuts a run at its tool call and leaves the session idle, owing its result)
  | { sessionId: string; state: 'idle'; below?: true; held?: 'owner' | 'lead' }
  // a question an agent the caller dispatched is blocked on (ask_agent); sessionId is the asker's
  | ({ state: 'question' } & AskedQuestion)
  // the wait ended early because a hold landed on the caller's own session (sessions/holdWake.ts)
  | { state: 'heldEarly' }
  // the wait ended early because nothing it waits on can report (sessions/waitStalled.ts)
  | { state: 'nothingRunning' };

// A question asked of the caller and not yet answered.
export interface AskedQuestion {
  questionId: string;
  // the asking session and its agent's name
  sessionId: string;
  agentName: string;
  text: string;
}

// How an ask ended: the answer, or no answer by the time the call had to return.
export type AskOutcome =
  | { state: 'answered'; answer: string }
  // whether the question had reached the agent it was asked of (sessions/questions.ts)
  | { state: 'unanswered'; delivered: boolean; takenBack: boolean; waitedMs: number };

export interface StatusEntry {
  sessionId: string;
  title: string | null;
  running: boolean;
  // how long the current work has run; null when idle
  runMs: number | null;
  contextTokens: number | null;
  contextWindow: number | null;
  lastActivity: Date;
  // in brief mode: writing its back brief, or waiting for the caller to approve it
  backBrief: boolean;
  // paused by the caller: still in its last run (pausing), or holding (paused); none otherwise
  pause: SessionPause;
  // its last result could not be sent to the caller and waits for the caller's next wait_for_agents
  resultOwed: boolean;
}

// An agent the caller may dispatch (list_agents), with the projects it can be started in.
export interface DispatchTargetEntry {
  agentId: number;
  name: string;
  // one line saying what the agent is for; null when none was written
  description: string | null;
  // attached to the agent (by hand or through its org group) and ready to launch in
  projects: Array<{ projectId: number; name: string }>;
  // attached but not ready (a clone still running or failed, or its folder gone): dispatch refuses them
  notReady: Array<{ projectId: number; name: string }>;
  // the seat's cap on running sessions of this agent; null is no cap
  maxRunning: number | null;
  // the agent starts in brief mode and reports a back brief first
  backBrief: boolean;
}

// What change_project did: `moved` the caller's session, or found it `unchanged` because it was
// already there (project is null for no project, a scratch folder), or only `listed` where the
// session is and the projects it may move to, when no project was named.
export interface ProjectRef {
  projectId: number;
  name: string;
}

export type ProjectMove =
  | { state: 'moved' | 'unchanged'; project: ProjectRef | null }
  | {
      state: 'listed';
      current: ProjectRef | null;
      ready: Array<ProjectRef>;
      notReady: Array<ProjectRef>;
    };

// A session below the one stopped (at any depth) whose run was running and was stopped with it:
// ended is false when the stop was sent but the run had not ended by the time the call had to answer.
export interface KilledBelow {
  sessionId: string;
  ended: boolean;
}

export type KillOutcome =
  | { sessionId: string; state: 'notRunning'; below: Array<KilledBelow> }
  | { sessionId: string; state: 'stopped'; report: AgentReport; below: Array<KilledBelow> }
  // the stop was sent but the run had not ended by the time the call had to answer
  | { sessionId: string; state: 'stopping'; below: Array<KilledBelow> };

// A seat of the caller's user's org chart, by its agent (view_org).
export interface OrgSeatEntry {
  agentId: number;
  name: string;
  // one line saying what the agent is for; null when none was written
  description: string | null;
}

export interface OrgLineEntry {
  kind: OrgLineKind;
  from: { agentId: number; name: string };
  to: { agentId: number; name: string };
  // the line's switches; only a delegate line's are read
  backBrief: boolean;
  closingChecklist: boolean;
  // the target seat's cap on running sessions of its agent; null is no cap
  maxRunning: number | null;
}

// The caller's user's whole chart, each list by name, then agent id.
export interface OrgChartEntry {
  seats: Array<OrgSeatEntry>;
  lines: Array<OrgLineEntry>;
  // the seats the owner has drawn a line to
  reportsToOwner: Array<OrgSeatEntry>;
}

// One agent's place in the chart, read from what a session of it started now gets.
export interface OrgAgentEntry extends OrgSeatEntry {
  seated: boolean;
  // the agents that may dispatch it, whom it may dispatch, and whom it consults or is consulted by
  dispatchedBy: Array<OrgSeatEntry>;
  dispatches: Array<OrgSeatEntry>;
  consults: Array<OrgSeatEntry>;
  // its hub tools (org/reach.ts grantedHubTools), in hubTools order
  granted: Array<HubToolName>;
  // the text it receives about its lines (context/lineContext.ts), each block under its title
  lineContext: Array<{ title: string; text: string }>;
}

// An item of the caller's user's library as a list shows it (read_agent, read_rule, read_runbook).
// description is null only for an agent that has none.
export interface LibraryListEntry {
  id: number;
  name: string;
  description: string | null;
}

// An item named by id, where one library item is shown with the ones it is used with.
export interface LibraryRef {
  id: number;
  name: string;
}

// A rule or runbook as a list shows it: `project` is the project it belongs to, whose sessions it
// reaches by itself, null for a global item (library/agentLibrary.ts reachesSession).
export interface LibraryItemListEntry extends LibraryListEntry {
  project: LibraryRef | null;
}

export interface LibraryRuleListEntry extends LibraryItemListEntry {
  trigger: RuleAttributes['trigger'];
}

// One agent whole, with what it gets (the same test as everywhere, library/agentLibrary.ts).
/*
 * One agent whole. Every list write_agent replaces is here as it is stored, so an agent proposing a
 * change starts from the current list: tools, roles, the rules and runbooks attached by hand, the
 * exclusions and the projects, with defaultWatch and boardScope; boardGrants, which write_agent
 * cannot change, rides along for reading. rules and runbooks are what it
 * gets in the end (roles and hand, less exclusions), from the resolver the Library pages use.
 */
export interface LibraryAgentEntry extends LibraryListEntry {
  definition: string;
  model: string;
  effort: string;
  // the agent's own tool list, built-in and attach-granted hub tools, as write_agent's tools holds it
  tools: Array<string>;
  // every hub tool it has (org/reach.ts grantedHubTools), its org lines' included, in hubTools order
  hubTools: Array<HubToolName>;
  rules: Array<LibraryRef>;
  runbooks: Array<LibraryRef>;
  handRules: Array<LibraryRef>;
  handRunbooks: Array<LibraryRef>;
  excludedRules: Array<LibraryRef>;
  excludedRunbooks: Array<LibraryRef>;
  // the projects attached to it by hand, by name then id: what write_agent replaces
  projects: Array<LibraryRef>;
  // the further projects its seat's org group is linked to, by name then id; write_agent leaves them
  groupProjects: Array<LibraryRef>;
  // the remote MCP servers attached to it, by name then id
  mcpServers: Array<LibraryRef>;
  // the roles it holds, by name then id
  roles: Array<LibraryRef>;
  defaultWatch: string;
  boardScope: string;
  // the statuses whose cards it may move out of, in the board's order; empty for none
  boardGrants: Array<string>;
}

// One rule whole, with the agents that get it and its roles.
export interface LibraryRuleEntry extends LibraryRuleListEntry {
  content: string;
  agents: Array<LibraryRef>;
  roles: Array<LibraryRef>;
}

// One runbook whole, with the agents that get it and its roles.
export interface LibraryRunbookEntry extends LibraryItemListEntry {
  content: string;
  agents: Array<LibraryRef>;
  roles: Array<LibraryRef>;
}

// A role of the caller's user's as the list shows it (read_role): how many agents hold it, and how
// many rules and runbooks it carries.
export interface LibraryRoleListEntry extends LibraryRef {
  agents: number;
  rules: number;
  runbooks: number;
}

// A project of the caller's user's as list_projects shows it. status is the project's own: only a
// 'ready' one can be launched in, and `failure` says why a 'failed' one is. githubUrl and
// workspacePath are where it lives, either or both.
export interface LibraryProjectEntry extends LibraryRef {
  description: string;
  status: 'cloning' | 'ready' | 'failed';
  failure: string | null;
  githubUrl: string | null;
  workspacePath: string | null;
}

// One role whole: the agents that hold it and the rules and runbooks it carries, each by name.
export interface LibraryRoleEntry extends LibraryRef {
  agents: Array<LibraryRef>;
  rules: Array<LibraryRef>;
  runbooks: Array<LibraryRef>;
}

export { gitOpNames } from './gitOps';
export type { DiffMode, GitOps, IssueState, PullState } from './gitOps';

/*
 * The Services tools' operations (sessions/hubServices.ts over services/projectTools.ts), bound to
 * the calling session: its own project's attachments only, the grant checked on every call. They
 * answer with names, states and scrubbed text, never a value a launch hands the agent; a refusal is
 * a HubToolError. `start` goes through the instances' one door and waits no longer than the run's
 * tool limit, whatever is still starting then going on; `signal` is the call's abort.
 */
export interface ServicesOps {
  status: () => Promise<ProjectServices>;
  start: (input: {
    service?: string | undefined;
    signal: AbortSignal | undefined;
  }) => Promise<StartResult>;
}

export interface HubOps
  extends
    SshOps,
    ToolchainOps,
    ExecutionOps,
    AarOps,
    PlanEditOps,
    PlanReadOps,
    SchedulerOps,
    ReconOps,
    OwnerQuestionOps,
    StepperOps,
    NoteOps,
    NoteCleanupOps,
    ArtifactOps,
    BrowserOps,
    ApiDriveOps,
    LibraryChangeOps {
  // starts the run and answers once the message is handed over, with the session it went to
  dispatch: (request: DispatchRequest) => Promise<{ sessionId: string; held: CreatedHeld | null }>;
  // the same, for a read-only consultant run in the caller's project, or in a scratch folder of its
  // own when the caller has no project
  consult: (request: ConsultRequest) => Promise<{ sessionId: string; held: CreatedHeld | null }>;
  // no ids: every session the caller dispatched or asked that is running now; an empty answer
  // means none is running and no question is open
  wait: (
    sessionIds: Array<string> | undefined,
    until: 'all' | 'any',
    signal: AbortSignal | undefined,
  ) => Promise<Array<WaitEntry>>;
  // no ids: the sessions the caller dispatched itself; given ids may also be below them (hubOps.ts belowSight)
  status: (sessionIds: Array<string> | undefined) => Promise<Array<StatusEntry>>;
  // the agents the caller's seat may dispatch, by name, with their projects
  agents: () => Promise<Array<DispatchTargetEntry>>;
  holders: (query: HolderQuery) => Promise<HoldersAnswer>;
  // kill_agent: cancels the session's run and those below it, dropping what they had unread (sessions/kill.ts)
  kill: (sessionId: string, signal: AbortSignal | undefined) => Promise<KillOutcome>;
  // stop_agent: interrupts the session's run and those below it now and holds them (sessions/pause.ts)
  stop: (sessionId: string) => Promise<PauseOutcome>;
  // pause_agent: holds the session after its running tool call; resume_agent releases the agent's
  // hold (sessions/pause.ts)
  pause: (sessionId: string) => Promise<PauseOutcome>;
  resume: (sessionId: string) => Promise<ResumeOutcome>;
  // asks the session that dispatched the caller, and answers once it is answered or the cap runs out;
  // attachmentIds are images and files of the caller's own session to pass on with the question
  ask: (
    text: string,
    signal: AbortSignal | undefined,
    attachmentIds?: Array<string>,
  ) => Promise<AskOutcome>;
  // answers a question asked of the caller, passing images and files of its own session on with the answer
  answer: (questionId: string, text: string, attachmentIds?: Array<string>) => Promise<void>;
  // the questions asked of the caller and not yet answered
  questions: () => Promise<Array<AskedQuestion>>;
  // the caller's user's whole org chart, read only
  orgChart: () => Promise<OrgChartEntry>;
  // one of the caller's user's agents in that chart; another user's answers as a missing one
  orgAgent: (agentId: number) => Promise<OrgAgentEntry>;
  // the caller's user's agents, rules and runbooks, each by name then id, read only; an id that is
  // not the caller's user's answers as a missing one
  libraryAgents: () => Promise<Array<LibraryListEntry>>;
  libraryAgent: (agentId: number) => Promise<LibraryAgentEntry>;
  libraryRules: () => Promise<Array<LibraryRuleListEntry>>;
  libraryRule: (ruleId: number) => Promise<LibraryRuleEntry>;
  libraryRunbooks: () => Promise<Array<LibraryItemListEntry>>;
  libraryRunbook: (runbookId: number) => Promise<LibraryRunbookEntry>;
  libraryRoles: () => Promise<Array<LibraryRoleListEntry>>;
  libraryRole: (roleId: number) => Promise<LibraryRoleEntry>;
  // the caller's user's projects, by name then id, read only
  libraryProjects: () => Promise<Array<LibraryProjectEntry>>;
  // the caller's user's remote MCP servers, by name, read only, with the tool names of the last Test
  libraryMcpServers: () => Promise<Array<LibraryMcpServerEntry>>;
  // moves the caller's own session, for its next run, to a project attached to its agent and ready
  // to launch in, or to no project with null; undefined moves nothing and lists where it is and
  // where it may go (sessions/hubProject.ts)
  changeProject: (projectId: number | null | undefined) => Promise<ProjectMove>;
  // copies an image file inside the caller's own working directory into its session's chat and
  // answers the stored image (sessions/hubImages.ts)
  shareImage: (path: string) => Promise<SessionImage>;
  // copies a file (pdf, text, docx, xlsx or pptx) inside the caller's own working directory, sandbox
  // /tmp or HOME or tool-results folder into its session's chat as a file of source `agent` and
  // answers the stored file (sessions/hubImages.ts, files/share.ts)
  shareFile: (path: string) => Promise<SessionFile>;
  // copies an image of the caller's own session to the session that dispatched it, or to the owner's
  // main chat at the top of its chain, as a hub message, and answers where it went
  // (sessions/hubForward.ts)
  forwardImage: (imageId: string, to: ForwardTarget) => Promise<ForwardedImage>;
  // copies a file of the caller's own session into the session that dispatched it or the owner's
  // main chat and sends it with a hub message (sessions/hubForward.ts, images/pass.ts)
  forwardFile: (fileId: string, to: ForwardTarget) => Promise<ForwardedFile>;
  suggest: (sessionId: string, text: string) => Promise<{ sessionId: string; agentName: string }>;
  // hands the caller's own session's work to a fresh successor, answers its session id, and ends the
  // caller's step; a refusal (a conflict of handOff.ts) is a HubToolError (sessions/hubHandOff.ts)
  handOff: (handoff: Handoff) => Promise<{ sessionId: string }>;
  // the task board as the caller sees it (board/visibility.ts): a card it does not see answers as
  // a missing one. Every write acts as the caller's agent and session.
  boardRead: (filter: BoardFilter) => Promise<AgentBoard>;
  taskRead: (id: number) => Promise<AgentTaskDetail>;
  taskAccept: (id: number) => Promise<{ task: TaskView; grounding: string }>;
  taskMove: (request: {
    id: number;
    to: TaskStatus;
    reason?: string | undefined;
    blockedBy?: BlockedBy | undefined;
    noSteps?: string | undefined;
    skippedSteps?: Array<{ stepId: number; reason: string }> | undefined;
    claims?: Array<Claim> | undefined;
  }) => Promise<TaskView>;
  taskUpdate: (request: {
    id: number;
    version?: number | undefined;
    fields: TaskFields;
    todos: TodoChanges;
  }) => Promise<{ task: TaskView; todos: Array<TaskTodoView> }>;
  taskCreate: (input: TaskCreate) => Promise<TaskView>;
  // records a lesson written by the caller's agent, pending (or parked past the plan's third)
  lessonRecord: (input: {
    class: string;
    cause: string;
    appliesWhen: string;
    changeTargetKind: string;
    changeTarget: string;
    endState: string;
    cost?: string | undefined;
    fromPlanId: number;
    aarItem?: { kind: AarItemKind; number: number } | undefined;
    instanceTaskId?: number | undefined;
    instanceSessionId?: string | undefined;
  }) => Promise<LessonView>;
  // approves or archives a lesson written by an agent the caller leads
  lessonReview: (request: {
    id: number;
    status: 'approved' | 'archived';
    reason?: string | undefined;
  }) => Promise<LessonView>;
  // the pending and parked lessons the caller may review
  lessonsReviewable: () => Promise<Array<LessonView>>;
  // marks an approved lesson applied, as the agent the owner sent it to (or a hand_off successor)
  lessonMarkApplied: (request: {
    id: number;
    planId: number;
  }) => Promise<{ view: LessonView; alreadyApplied: boolean }>;
  // files a suggestion about the hub as the caller's agent, open (refused past the open cap)
  suggestionFile: (input: {
    kind: string;
    title: string;
    body: string;
    targetTool?: string | null | undefined;
  }) => Promise<HubSuggestionView>;
  // guided planning sessions of the caller's agent (planning/sessions.ts): open one, answer, defer
  // or revisit a question by its key, read one, or list the open and waiting ones
  planStart: (line?: { parentPlanId: number; lineKey: string }) => Promise<PlanStep>;
  // `signal` fires when the caller's run ends, which stops a wait on the owner's chat
  planAnswer: (
    request: {
      planSessionId: number;
      questionKey: string;
      answer: Record<string, unknown>;
    },
    signal?: AbortSignal,
  ) => Promise<PlanStep>;
  planDefer: (request: { planSessionId: number; questionKey: string }) => Promise<PlanStep>;
  planRevisit: (request: { planSessionId: number; questionKey: string }) => Promise<PlanStep>;
  planAbandon: (request: { planSessionId: number; reason: string }) => Promise<PlanStep>;
  planStatus: (planSessionId: number) => Promise<PlanStep>;
  // reopens a strategic parent's answer from a round's decision card (planning/revise.ts)
  planReviseParent: (request: {
    taskId: number;
    questionKey: string;
    finding: string;
  }) => Promise<Revised>;
  planList: () => Promise<Array<PlanSessionView>>;
  // the caller's session's watches; true when the watch was added or removed, false when it
  // already was or was not there
  taskWatch: (target: { kind: 'task' | 'plan'; id: number }) => Promise<boolean>;
  taskUnwatch: (target: { kind: 'task' | 'plan'; id: number }) => Promise<boolean>;
  // the caller's default watch on the cards a session it sent work to holds; never rejects
  watchHeld: (sessionId: string) => Promise<void>;
  // the git and GitHub tools (GitOps above)
  git: GitOps;
  // the Services tools (ServicesOps above)
  services: ServicesOps;
}

// The ops sessions/hubOps.ts leaves to the files that make them: the dispatchable agents
// (hubAgents.ts), pause, stop and resume (pause.ts), kill (kill.ts), a question to the owner (ownerQuestions.ts),
// the org chart (hubOrg.ts), the library reads roles and projects (hubLibrary.ts), the library change
// proposals (hubLibraryWrite.ts), the task board (hubBoard.ts), guided planning (hubPlan.ts), the session's own project (hubProject.ts), its
// git worktree and GitHub repository (hubGit.ts), its project's services (hubServices.ts), its servers over SSH (hubSsh.ts), its toolchain requests (toolchainRequests.ts), its code (hubRecon.ts), its notes (hubNotes.ts).
export type OpsMadeElsewhere =
  | 'agents'
  | 'holders'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'kill'
  | 'orgChart'
  | 'orgAgent'
  | 'libraryAgents'
  | 'libraryAgent'
  | 'libraryRules'
  | 'libraryRule'
  | 'libraryRunbooks'
  | 'libraryRunbook'
  | 'libraryRoles'
  | 'libraryRole'
  | 'libraryProjects'
  | 'libraryMcpServers'
  | 'changeProject'
  | 'shareImage'
  | 'shareFile'
  | 'handOff'
  | 'askOwner'
  | 'discussFirst'
  | 'stepper'
  | 'boardRead'
  | 'taskRead'
  | 'planRead'
  | 'taskAccept'
  | 'taskMove'
  | 'taskEscalate'
  | 'taskVerdict'
  | 'aarRead'
  | 'aarSubmit'
  | 'recon'
  | 'taskUpdate'
  | 'taskCreate'
  | 'lessonRecord'
  | 'lessonReview'
  | 'lessonsReviewable'
  | 'lessonMarkApplied'
  | 'suggestionFile'
  | 'planStart'
  | 'planAnswer'
  | 'planDefer'
  | 'planRevisit'
  | 'planAbandon'
  | 'planStatus'
  | 'planReviseParent'
  | 'planList'
  | keyof PlanEditOps
  | keyof SchedulerOps
  | 'taskWatch'
  | 'taskUnwatch'
  | 'watchHeld'
  | 'git'
  | 'services'
  | 'ssh'
  | 'sshFetch'
  | 'sshProbe'
  | 'sshAccessRequest'
  | 'toolchainRequest'
  | keyof NoteOps
  | keyof ArtifactOps
  | keyof BrowserOps
  | keyof ApiDriveOps
  | keyof LibraryChangeOps
  | keyof NoteCleanupOps;

// What a tool hands back to the CLI: text only. The index signature is the MCP result type's,
// which allows fields of its own beside these.
export interface ToolText {
  [field: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export const toolText = (text: string, isError = false): ToolText => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

// The signal the SDK passes a handler: it fires when the call times out or the caller's run ends.
export const signalOf = (extra: unknown): AbortSignal | undefined =>
  typeof extra === 'object' &&
  extra !== null &&
  'signal' in extra &&
  extra.signal instanceof AbortSignal
    ? extra.signal
    : undefined;

// Text a sentence follows: it ends in one full stop. None is added after a full stop, ! or ? (with
// any closing quote or bracket after it, as in `he said "stop."`), or after a colon, which opens
// what follows.
const SENTENCE_END = /(?:[.!?]["'”’)\]}»]*|:)$/;

export const endSentence = (text: string): string => {
  const trimmed = text.trim();
  return SENTENCE_END.test(trimmed) ? trimmed : `${trimmed}.`;
};

// A thrown error as the agent reads it.
export const failure = (prefix: string, error: unknown): ToolText => {
  if (error instanceof HubToolError) return toolText(`${prefix}: ${error.message}`, true);
  console.error(`${prefix}: unexpected error`, error);
  return toolText(`${prefix}: the hub could not do this. Try again later.`, true);
};

export const runTool = async (prefix: string, op: () => Promise<string>): Promise<ToolText> => {
  try {
    return toolText(await op());
  } catch (error) {
    return failure(prefix, error);
  }
};
