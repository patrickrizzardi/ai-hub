import type { DiffMode } from '../../git/repoGit';
import type {
  BlockedBy,
  Claim,
  TaskCreate,
  TaskFields,
  TaskStatus,
  TaskTodoView,
  TaskView,
} from '../../../../shared/validation/Board';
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
import type { ReconOps } from './reconOps';
import type { SshOps } from './sshOps';
import type { ExecutionOps } from './executionOps';
import type { ArtifactOps } from './artifactOps';
import type { NoteCleanupOps, NoteOps } from './noteOps';
import type { OwnerQuestionOps } from './ownerQuestionOps';
import type { TodoChanges } from '../../board/todos';
import type { ProjectServices, StartResult } from '../../services/projectTools';
import type {
  LibraryToolProposal,
  LibraryDeleteProposal,
} from '../../../../shared/validation/LibraryChange';
import type { OrgLineKind } from '../../../../shared/validation/Org';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import type { RunErrorKind, RunOutcome } from '../../../../shared/validation/Run';
import type { SessionPause } from '../../../../shared/validation/Session';
import type { SessionImage } from '../../../../shared/validation/SessionImage';
import type { TurnTokens } from '../usage';
import type { PauseOutcome, ResumeOutcome } from './pauseOutcome';
import type { LibraryMcpServerEntry } from './libraryMcp';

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

export type { SshAnswer, SshRequestAnswer } from './sshOps';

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
      taskId?: number;
      // what the replaced session left, required with replacesSessionId (sessions/replacementHandoff.ts)
      handoff?: Handoff;
    }
  | { sessionId: string; text: string; interrupt: boolean; approve: boolean };

// A question for a new consultant of a definition, or a follow-up to one the caller asked before.
export type ConsultRequest =
  { agentId: number; text: string } | { sessionId: string; text: string };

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
  // the last answer block of the last run; empty when it wrote none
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
  | { sessionId: string; state: 'running'; runMs: number }
  // not running, and its last result has already reached the dispatcher
  | { sessionId: string; state: 'idle' }
  // a question an agent the caller dispatched is blocked on (ask_agent); sessionId is the asker's
  | ({ state: 'question' } & AskedQuestion);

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
  | { state: 'unanswered'; delivered: boolean; waitedMs: number };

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
}

// The holds a session was created under, each of whom releases it (null in a dispatch's answer when
// none): `owner` the owner's own Pause or Stop on the caller, `ownerWide` his Pause all or Stop all,
// `agent` a lead's pause_agent or stop_agent.
export interface CreatedHeld {
  owner: boolean;
  ownerWide: boolean;
  agent: boolean;
}

// An agent the caller may dispatch (list_agents), with the projects it can be started in.
export interface DispatchTargetEntry {
  agentId: number;
  name: string;
  // one line saying what the agent is for; null when none was written
  description: string | null;
  // attached to the agent and ready to launch in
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
  // the projects it may be launched in, by name then id
  projects: Array<LibraryRef>;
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

/*
 * The git and GitHub tools' operations (sessions/hubGit.ts), bound to the calling session: its own
 * worktree, its own project's GitHub repository, its own branch's pull request. Each answers with the
 * text the agent reads, already capped and scrubbed of the user's secret values; a refusal is a
 * HubToolError. The gated ones (push, prCreate, prMerge, issueCreate, merge, and worktreeRemove of a
 * worktree holding unsaved work) answer at once: done, when the project lets them run without the
 * owner, or submitted for the owner's approval, the decision following as a hub message.
 */
export type { DiffMode };
export type PullState = 'open' | 'closed';
export type IssueState = 'open' | 'closed' | 'all';

export interface GitOps {
  worktreeCreate: (input: { branch: string; base?: string | undefined }) => Promise<string>;
  worktreeStatus: () => Promise<string>;
  worktreeRemove: (input: { reason?: string | undefined }) => Promise<string>;
  status: () => Promise<string>;
  diff: (input: { mode: DiffMode; paths?: Array<string> | undefined }) => Promise<string>;
  log: (input: { limit?: number | undefined }) => Promise<string>;
  commit: (input: {
    message: string;
    paths?: Array<string> | undefined;
    trailers?: Array<string> | undefined;
  }) => Promise<string>;
  push: (input: { reason?: string | undefined }) => Promise<string>;
  sync: (input: { abort?: boolean | undefined }) => Promise<string>;
  merge: (input: { reason?: string | undefined }) => Promise<string>;
  attachGithub: (input: { url: string; reason?: string | undefined }) => Promise<string>;
  prCreate: (input: {
    title: string;
    body: string;
    base?: string | undefined;
    draft?: boolean | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
  prRead: (input: { number?: number | undefined }) => Promise<string>;
  prComment: (input: { body: string; number?: number | undefined }) => Promise<string>;
  prUpdate: (input: {
    title?: string | undefined;
    body?: string | undefined;
    state?: PullState | undefined;
  }) => Promise<string>;
  prMerge: (input: {
    method?: 'merge' | 'squash' | 'rebase' | undefined;
    deleteBranch?: boolean | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
  issueRead: (input: { number: number }) => Promise<string>;
  issueList: (input: {
    state?: IssueState | undefined;
    labels?: Array<string> | undefined;
    limit?: number | undefined;
  }) => Promise<string>;
  issueComment: (input: { number: number; body: string }) => Promise<string>;
  issueCreate: (input: {
    title: string;
    body: string;
    labels?: Array<string> | undefined;
    reason?: string | undefined;
  }) => Promise<string>;
  checks: () => Promise<string>;
  ciLogs: (input: { jobId: number }) => Promise<string>;
  waitForChecks: (signal: AbortSignal | undefined) => Promise<string>;
  ciRerunFailed: () => Promise<string>;
}

export const gitOpNames = [
  'worktreeCreate',
  'worktreeStatus',
  'worktreeRemove',
  'status',
  'diff',
  'log',
  'commit',
  'push',
  'sync',
  'merge',
  'attachGithub',
  'prCreate',
  'prRead',
  'prComment',
  'prUpdate',
  'prMerge',
  'issueRead',
  'issueList',
  'issueComment',
  'issueCreate',
  'checks',
  'ciLogs',
  'waitForChecks',
  'ciRerunFailed',
] as const satisfies ReadonlyArray<keyof GitOps>;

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
    ExecutionOps,
    AarOps,
    PlanEditOps,
    PlanReadOps,
    ReconOps,
    OwnerQuestionOps,
    NoteOps,
    NoteCleanupOps,
    ArtifactOps {
  // starts the run and answers once the message is handed over, with the session it went to
  dispatch: (request: DispatchRequest) => Promise<{ sessionId: string; held: CreatedHeld | null }>;
  // the same, for a read-only consultant run in the caller's project, or in a scratch folder of its
  // own when the caller has no project
  consult: (request: ConsultRequest) => Promise<{ sessionId: string; held: CreatedHeld | null }>;
  wait: (
    sessionIds: Array<string>,
    until: 'all' | 'any',
    signal: AbortSignal | undefined,
  ) => Promise<Array<WaitEntry>>;
  // no ids: the sessions the caller dispatched itself
  status: (sessionIds: Array<string> | undefined) => Promise<Array<StatusEntry>>;
  // the agents the caller's seat may dispatch, by name, with their projects
  agents: () => Promise<Array<DispatchTargetEntry>>;
  // kill_agent: cancels the session's run and those below it, dropping what they had unread (sessions/kill.ts)
  kill: (sessionId: string, signal: AbortSignal | undefined) => Promise<KillOutcome>;
  // stop_agent: interrupts the session's run and those below it now and holds them (sessions/pause.ts)
  stop: (sessionId: string) => Promise<PauseOutcome>;
  // pause_agent: holds the session after its running tool call; resume_agent releases the agent's
  // hold (sessions/pause.ts)
  pause: (sessionId: string) => Promise<PauseOutcome>;
  resume: (sessionId: string) => Promise<ResumeOutcome>;
  // asks the session that dispatched the caller, and answers once it is answered or the cap runs out
  ask: (text: string, signal: AbortSignal | undefined) => Promise<AskOutcome>;
  // answers a question asked of the caller
  answer: (questionId: string, text: string) => Promise<void>;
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
  // copies an image of the caller's own session to the session that dispatched it, or to the owner's
  // main chat at the top of its chain, as a hub message, and answers where it went
  // (sessions/hubForward.ts)
  forwardImage: (imageId: string, to: ForwardTarget) => Promise<ForwardedImage>;
  // hands the caller's own session's work to a fresh successor, answers its session id, and ends the
  // caller's step; a refusal (a conflict of handOff.ts) is a HubToolError (sessions/hubHandOff.ts)
  handOff: (handoff: Handoff) => Promise<{ sessionId: string }>;
  // records a change to the caller's user's library as a request for the owner's approval and
  // answers with its id at once, and the id of the caller's earlier pending request for the same
  // item it replaced (null when none); nothing is applied until the owner approves it
  proposeLibraryChange: (
    proposal: LibraryToolProposal,
  ) => Promise<{ changeId: number; replacedChangeId: number | null }>;
  // the same for deleting one of the caller's user's items: recorded for the owner's approval,
  // deleted only once approved; answers with the request's id and the earlier pending delete of the
  // item it replaced (null when none)
  proposeLibraryDelete: (
    proposal: LibraryDeleteProposal,
  ) => Promise<{ changeId: number; replacedChangeId: number | null }>;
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
// git worktree and GitHub repository (hubGit.ts), its project's services (hubServices.ts), its servers over SSH (hubSsh.ts), its code (hubRecon.ts), its notes (hubNotes.ts).
export type OpsMadeElsewhere =
  | 'agents'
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
  | 'handOff'
  | 'askOwner'
  | 'proposeLibraryChange'
  | 'proposeLibraryDelete'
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
  | 'taskWatch'
  | 'taskUnwatch'
  | 'watchHeld'
  | 'git'
  | 'services'
  | 'ssh'
  | 'sshProbe'
  | 'sshAccessRequest'
  | keyof NoteOps
  | keyof ArtifactOps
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
// `after` is a line the refusal ends with, such as what the agent does next.
export const failure = (prefix: string, error: unknown, after?: string): ToolText => {
  const tail = after === undefined ? '' : `\n${after}`;
  if (error instanceof HubToolError) return toolText(`${prefix}: ${error.message}${tail}`, true);
  console.error(`${prefix}: unexpected error`, error);
  return toolText(`${prefix}: the hub could not do this. Try again later.${tail}`, true);
};
