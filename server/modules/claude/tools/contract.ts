import { z } from 'zod';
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

export interface HubCaller {
  userId: number;
  sessionId: string;
}

export type { SshAnswer, SshFetchAnswer, SshRequestAnswer } from './sshOps';

export type ForwardTarget = 'dispatcher' | 'owner';

export interface ForwardedImage {
  to: ForwardTarget;
  sessionId: string;
  agentName: string;
  imageId: string;
}

export interface ForwardedFile {
  to: ForwardTarget;
  sessionId: string;
  agentName: string;
  fileId: string;
}

export class HubToolError extends Error {
  override readonly name = 'HubToolError';
}

export const refuseWhenNotAllowed = (refusal: string | null): void => {
  if (refusal !== null) {
    throw new HubToolError(`your request was refused, so nothing was asked: ${refusal}`);
  }
};

export const readOnly = { annotations: { readOnlyHint: true } };

const BRANCH_NAME_MAX = 200;

interface BranchFieldOptions {
  describe: string;
}

export function branchField(
  options: BranchFieldOptions & { optional: true },
): z.ZodOptional<z.ZodString>;
export function branchField(options: BranchFieldOptions & { optional?: false }): z.ZodString;
export function branchField({
  describe,
  optional = false,
}: BranchFieldOptions & { optional?: boolean }): z.ZodString | z.ZodOptional<z.ZodString> {
  const field = z.string().min(1).max(BRANCH_NAME_MAX);
  return optional ? field.optional().describe(describe) : field.describe(describe);
}

interface ReasonFieldOptions {
  max: number;
  describe: string;
  trim?: boolean;
  allowEmpty?: boolean;
}

export function reasonField(
  options: ReasonFieldOptions & { optional: true },
): z.ZodOptional<z.ZodString>;
export function reasonField(options: ReasonFieldOptions & { optional?: false }): z.ZodString;
export function reasonField({
  max,
  describe,
  trim = false,
  allowEmpty = false,
  optional = false,
}: ReasonFieldOptions & { optional?: boolean }): z.ZodString | z.ZodOptional<z.ZodString> {
  const trimmed = trim ? z.string().trim() : z.string();
  const field = (allowEmpty ? trimmed : trimmed.min(1)).max(max);
  return optional ? field.optional().describe(describe) : field.describe(describe);
}

export type DispatchRequest =
  | {
      agentId: number;
      projectId: number | null;
      text: string;
      worktree?: { branch: string; base?: string | undefined };
      replacesSessionId?: string;
      taskId: number;
      handoff?: Handoff;
      statedBrief?: string;
      attachmentIds?: Array<string>;
    }
  | {
      sessionId: string;
      text: string;
      interrupt: boolean;
      approve: boolean;
      attachmentIds?: Array<string>;
    };

export type ConsultRequest =
  | { agentId: number; text: string; attachmentIds?: Array<string> }
  | { sessionId: string; text: string; attachmentIds?: Array<string> };

export interface ReportContext {
  tokens: number;
  window: number;
  nudged: boolean;
}

export interface AgentReport {
  sessionId: string;
  ended: RunOutcome;
  interruptions: number;
  reply: string;
  error: string | null;
  errorKind: RunErrorKind | null;
  runMs: number;
  tokens: TurnTokens;
  backBrief: boolean;
  context: ReportContext | null;
}

export type WaitEntry =
  | { sessionId: string; state: 'finished'; report: AgentReport }
  | { sessionId: string; state: 'running'; runMs: number; held?: 'owner' | 'lead' }
  | { sessionId: string; state: 'idle'; below?: true; held?: 'owner' | 'lead' }
  | ({ state: 'question' } & AskedQuestion)
  | { state: 'heldEarly' }
  | { state: 'nothingRunning' };

export interface AskedQuestion {
  questionId: string;
  sessionId: string;
  agentName: string;
  text: string;
}

export type AskOutcome =
  | { state: 'answered'; answer: string }
  | { state: 'unanswered'; delivered: boolean; takenBack: boolean; waitedMs: number };

export interface StatusEntry {
  sessionId: string;
  title: string | null;
  running: boolean;
  runMs: number | null;
  contextTokens: number | null;
  contextWindow: number | null;
  lastActivity: Date;
  backBrief: boolean;
  pause: SessionPause;
  resultOwed: boolean;
}

export interface DispatchTargetEntry {
  agentId: number;
  name: string;
  description: string | null;
  projects: Array<{ projectId: number; name: string }>;
  notReady: Array<{ projectId: number; name: string }>;
  maxRunning: number | null;
  backBrief: boolean;
}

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

export interface KilledBelow {
  sessionId: string;
  ended: boolean;
}

export type KillOutcome =
  | { sessionId: string; state: 'notRunning'; below: Array<KilledBelow> }
  | { sessionId: string; state: 'stopped'; report: AgentReport; below: Array<KilledBelow> }
  | { sessionId: string; state: 'stopping'; below: Array<KilledBelow> };

export interface OrgSeatEntry {
  agentId: number;
  name: string;
  description: string | null;
}

export interface OrgLineEntry {
  kind: OrgLineKind;
  from: { agentId: number; name: string };
  to: { agentId: number; name: string };
  backBrief: boolean;
  closingChecklist: boolean;
  maxRunning: number | null;
}

export interface OrgChartEntry {
  seats: Array<OrgSeatEntry>;
  lines: Array<OrgLineEntry>;
  reportsToOwner: Array<OrgSeatEntry>;
}

export interface OrgAgentEntry extends OrgSeatEntry {
  seated: boolean;
  dispatchedBy: Array<OrgSeatEntry>;
  dispatches: Array<OrgSeatEntry>;
  consults: Array<OrgSeatEntry>;
  granted: Array<HubToolName>;
  lineContext: Array<{ title: string; text: string }>;
}

export interface LibraryListEntry {
  id: number;
  name: string;
  description: string | null;
}

export interface LibraryRef {
  id: number;
  name: string;
}

export interface LibraryItemListEntry extends LibraryListEntry {
  project: LibraryRef | null;
}

export interface LibraryRuleListEntry extends LibraryItemListEntry {
  trigger: RuleAttributes['trigger'];
}

export interface LibraryAgentEntry extends LibraryListEntry {
  definition: string;
  model: string;
  effort: string;
  tools: Array<string>;
  hubTools: Array<HubToolName>;
  rules: Array<LibraryRef>;
  runbooks: Array<LibraryRef>;
  handRules: Array<LibraryRef>;
  handRunbooks: Array<LibraryRef>;
  excludedRules: Array<LibraryRef>;
  excludedRunbooks: Array<LibraryRef>;
  projects: Array<LibraryRef>;
  groupProjects: Array<LibraryRef>;
  mcpServers: Array<LibraryRef>;
  roles: Array<LibraryRef>;
  defaultWatch: string;
  boardScope: string;
  boardGrants: Array<string>;
}

export interface LibraryRuleEntry extends LibraryRuleListEntry {
  content: string;
  agents: Array<LibraryRef>;
  roles: Array<LibraryRef>;
}

export interface LibraryRunbookEntry extends LibraryItemListEntry {
  content: string;
  agents: Array<LibraryRef>;
  roles: Array<LibraryRef>;
}

export interface LibraryRoleListEntry extends LibraryRef {
  agents: number;
  rules: number;
  runbooks: number;
}

export interface LibraryProjectEntry extends LibraryRef {
  description: string;
  status: 'cloning' | 'ready' | 'failed';
  failure: string | null;
  githubUrl: string | null;
  workspacePath: string | null;
}

export interface LibraryRoleEntry extends LibraryRef {
  agents: Array<LibraryRef>;
  rules: Array<LibraryRef>;
  runbooks: Array<LibraryRef>;
}

export { gitOpNames } from './gitOps';
export type { DiffMode, GitOps, IssueState, PullState } from './gitOps';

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
  dispatch: (request: DispatchRequest) => Promise<{ sessionId: string; held: CreatedHeld | null }>;
  consult: (request: ConsultRequest) => Promise<{ sessionId: string; held: CreatedHeld | null }>;
  wait: (
    sessionIds: Array<string> | undefined,
    until: 'all' | 'any',
    signal: AbortSignal | undefined,
  ) => Promise<Array<WaitEntry>>;
  status: (sessionIds: Array<string> | undefined) => Promise<Array<StatusEntry>>;
  agents: () => Promise<Array<DispatchTargetEntry>>;
  holders: (query: HolderQuery) => Promise<HoldersAnswer>;
  kill: (sessionId: string, signal: AbortSignal | undefined) => Promise<KillOutcome>;
  stop: (sessionId: string) => Promise<PauseOutcome>;
  pause: (sessionId: string) => Promise<PauseOutcome>;
  resume: (sessionId: string) => Promise<ResumeOutcome>;
  ask: (
    text: string,
    signal: AbortSignal | undefined,
    attachmentIds?: Array<string>,
  ) => Promise<AskOutcome>;
  answer: (questionId: string, text: string, attachmentIds?: Array<string>) => Promise<void>;
  questions: () => Promise<Array<AskedQuestion>>;
  orgChart: () => Promise<OrgChartEntry>;
  orgAgent: (agentId: number) => Promise<OrgAgentEntry>;
  libraryAgents: () => Promise<Array<LibraryListEntry>>;
  libraryAgent: (agentId: number) => Promise<LibraryAgentEntry>;
  libraryRules: () => Promise<Array<LibraryRuleListEntry>>;
  libraryRule: (ruleId: number) => Promise<LibraryRuleEntry>;
  libraryRunbooks: () => Promise<Array<LibraryItemListEntry>>;
  libraryRunbook: (runbookId: number) => Promise<LibraryRunbookEntry>;
  libraryRoles: () => Promise<Array<LibraryRoleListEntry>>;
  libraryRole: (roleId: number) => Promise<LibraryRoleEntry>;
  libraryProjects: () => Promise<Array<LibraryProjectEntry>>;
  libraryMcpServers: () => Promise<Array<LibraryMcpServerEntry>>;
  changeProject: (projectId: number | null | undefined) => Promise<ProjectMove>;
  shareImage: (path: string) => Promise<SessionImage>;
  shareFile: (path: string) => Promise<SessionFile>;
  forwardImage: (imageId: string, to: ForwardTarget) => Promise<ForwardedImage>;
  forwardFile: (fileId: string, to: ForwardTarget) => Promise<ForwardedFile>;
  suggest: (sessionId: string, text: string) => Promise<{ sessionId: string; agentName: string }>;
  handOff: (handoff: Handoff) => Promise<{ sessionId: string }>;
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
  lessonReview: (request: {
    id: number;
    status: 'approved' | 'archived';
    reason?: string | undefined;
  }) => Promise<LessonView>;
  lessonsReviewable: () => Promise<Array<LessonView>>;
  lessonMarkApplied: (request: {
    id: number;
    planId: number;
  }) => Promise<{ view: LessonView; alreadyApplied: boolean }>;
  suggestionFile: (input: {
    kind: string;
    title: string;
    body: string;
    targetTool?: string | null | undefined;
  }) => Promise<HubSuggestionView>;
  planStart: (line?: { parentPlanId: number; lineKey: string }) => Promise<PlanStep>;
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
  planReviseParent: (request: {
    taskId: number;
    questionKey: string;
    finding: string;
  }) => Promise<Revised>;
  planList: () => Promise<Array<PlanSessionView>>;
  taskWatch: (target: { kind: 'task' | 'plan'; id: number }) => Promise<boolean>;
  taskUnwatch: (target: { kind: 'task' | 'plan'; id: number }) => Promise<boolean>;
  watchHeld: (sessionId: string) => Promise<void>;
  git: GitOps;
  services: ServicesOps;
}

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

export interface ToolText {
  [field: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export const toolText = (text: string, isError = false): ToolText => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

export const signalOf = (extra: unknown): AbortSignal | undefined =>
  typeof extra === 'object' &&
  extra !== null &&
  'signal' in extra &&
  extra.signal instanceof AbortSignal
    ? extra.signal
    : undefined;

const SENTENCE_END = /(?:[.!?]["'”’)\]}»]*|:)$/;

export const endSentence = (text: string): string => {
  const trimmed = text.trim();
  return SENTENCE_END.test(trimmed) ? trimmed : `${trimmed}.`;
};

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
