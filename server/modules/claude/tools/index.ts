import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import type {
  AnyZodRawShape,
  McpSdkServerConfigWithInstance,
  SdkMcpToolDefinition,
} from '@anthropic-ai/claude-agent-sdk';
import type { HubToolName } from '../../../../shared/validation/Claude';
import { readAarPackTool, submitAarTool } from './aar';
import { agentStatusTool } from './agentStatus';
import { apiDriveTool } from './apiDrive';
import { artifactCreateTool, artifactReadTool, artifactUpdateTool } from './artifacts';
import {
  browserClickTool,
  browserEndDriveTool,
  browserNavigateTool,
  browserScreenshotTool,
  browserSnapshotTool,
  browserStartDriveTool,
  browserTypeTool,
} from './browser';
import { browserRunScriptTool } from './browserScript';
import { answerAgentTool, askAgentTool } from './askAgent';
import { askUserQuestionTool } from './askUserQuestion';
import { stepperTool } from './stepper';
import { changeProjectTool } from './changeProject';
import { handOffTool } from './handOff';
import { forwardFileTool } from './forwardFile';
import { forwardImageTool } from './forwardImage';
import { shareFileTool } from './shareFile';
import { shareImageTool } from './shareImage';
import { consultAgentTool } from './consultAgent';
import {
  acceptTaskTool,
  moveTaskTool,
  reportUnderstandingTool,
  submitVerdictTool,
} from './boardMoves';
import { readBoardTool, readPlanTool, readTaskTool } from './boardRead';
import { unwatchTool, watchTool } from './boardWatch';
import { createTaskTool, updateTaskTool } from './boardWrite';
import { markLessonAppliedTool, recordLessonTool, reviewLessonTool } from './lessons';
import { suggestHubChangeTool } from './suggestions';
import { suggestTool } from './suggest';
import {
  planAnswerTool,
  planDeferTool,
  planRevisitTool,
  planAbandonTool,
  planStartTool,
  planReviseParentTool,
  planStatusTool,
} from './planning';
import { archivePlanTool, editPlanTool, readCancelledPlansTool } from './planEdit';
import {
  createScheduledJobTool,
  deleteScheduledJobTool,
  listScheduledJobsTool,
  previewScheduleTool,
  readScheduledJobTool,
  readScheduledRunTool,
  readScheduledRunsTool,
  runScheduledJobNowTool,
  updateScheduledJobTool,
} from './scheduler';
import { gitOpNames, HubToolError } from './contract';
import type { GitOps, HubOps } from './contract';
import { dispatchAgentTool } from './dispatchAgent';
import { findHoldersTool } from './findHolders';
import { listAgentsTool } from './listAgents';
import {
  createNoteTool,
  deleteNoteTool,
  listNotesTool,
  readArchivedNotesTool,
  readNoteTool,
  updateNoteTool,
} from './notes';
import { notesCleanupTool } from './notesCleanup';
import { listProjectsTool } from './listProjects';
import { killAgentTool } from './killAgent';
import { pauseAgentTool, resumeAgentTool } from './pauseAgent';
import { readAgentTool } from './readAgent';
import { readRoleTool } from './readRole';
import { reconTool } from './recon';
import { readRuleTool } from './readRule';
import { readToolsTool } from './readTools';
import { readRunbookTool } from './readRunbook';
import { servicesStartTool, servicesStatusTool } from './services';
import { sshTool } from './ssh';
import { sshFetchTool } from './sshFetch';
import { sshAccessRequestTool } from './sshAccessRequest';
import { toolchainRequestTool } from './toolchainRequest';
import {
  listLibraryChangesTool,
  readLibraryChangeTool,
  releaseLibraryChangeTool,
  withdrawLibraryChangeTool,
} from './libraryChanges';
import { sshProbeTool } from './sshProbe';
import type { HubToolLimits } from './settings';
import { stopAgentTool } from './stopAgent';
import { viewOrgTool } from './viewOrg';
import { waitForAgentsTool } from './waitForAgents';
import {
  writeAgentTool,
  writeProjectTool,
  writeRoleTool,
  writeRuleTool,
  writeRunbookTool,
} from './writeLibrary';
import { writeOrgTool } from './writeOrg';
import {
  gitCommitTool,
  gitDiffTool,
  gitLogTool,
  gitShowTool,
  gitReadTool,
  gitPushTool,
  gitStatusTool,
  gitSyncTool,
  gitMergeTool,
  gitAttachGithubTool,
  worktreeCreateTool,
  worktreeRemoveTool,
  worktreeStatusTool,
} from './git';
import {
  ciLogsTool,
  ciRerunFailedTool,
  ciRunsTool,
  issueCommentTool,
  issueCreateTool,
  issueListTool,
  issueReadTool,
  prChecksTool,
  prCommentTool,
  prCreateTool,
  prDiffTool,
  prListTool,
  prMergeTool,
  prProofTool,
  prReadTool,
  prUpdateTool,
  waitForChecksTool,
  waitForRunTool,
  watchRunTool,
  workflowDispatchTool,
} from './github';
import {
  deleteAgentTool,
  deleteRoleTool,
  deleteRuleTool,
  deleteRunbookTool,
} from './deleteLibrary';

/*
 * Every tool the hub itself serves to agents, in one place: each tool's file holds its description
 * and handler, and this registry names them and builds the set one run gets. A new hub tool is a
 * file here, a line in `registry`, and its name in hubTools (shared/validation/Claude.ts), and how
 * it is granted (modules/org/reach.ts grantedHubTools): by the org chart lines, or by attaching it
 * to the agent when its name is also in attachedHubTools.
 *
 * The tools are served by an in-process SDK MCP server named `hub`, built fresh for every run
 * (claude/execute.ts) from tools already bound to the calling session: the handlers run in the hub
 * process with the hub's privileges and reach the agent's confined CLI over its own stdio, so the
 * sandbox needs no route to the hub. Only the tools the agent is granted are built, and the
 * CLI runs only names in the run's allowedTools, which carries the same names (HubToolSet.names).
 *
 * One timeout covers every call of every hub tool, fixed for the run when its tools are built
 * (settings.ts), and it travels with the tools (HubToolSet) to the server that enforces it. Every
 * tool is deferred: the first request carries none of their definitions, and the agent loads the
 * ones it needs with ToolSearch (shared/validation/Claude.ts withToolSearch).
 */

export const HUB_SERVER_NAME = 'hub';

// oxlint-disable-next-line typescript/no-explicit-any -- the element type createSdkMcpServer itself takes
export type HubToolDefinition = SdkMcpToolDefinition<any>;

/*
 * A tool with its own input type, as one of the set. The SDK types a handler's input from the
 * tool's schema, and under strict function types a handler of one schema is not a handler of any
 * schema, so no tool() result is assignable to the list createSdkMcpServer takes without this one
 * cast. The SDK checks each call's input against the schema before the handler runs.
 */
const asMember = <Schema extends AnyZodRawShape>(
  definition: SdkMcpToolDefinition<Schema>,
): HubToolDefinition => definition as unknown as HubToolDefinition;

// How a tool is built: the run's ops and limits, and every tool the run is granted, for the few whose
// text depends on another tool the agent may not hold (the planning tools and plan_abandon).
type ToolBuilder = (
  ops: HubOps,
  limits: HubToolLimits,
  granted: ReadonlyArray<HubToolName>,
) => HubToolDefinition;

const registry: Record<HubToolName, ToolBuilder> = {
  mcp__hub__accept_task: (ops, _limits, granted) =>
    asMember(acceptTaskTool(ops, granted.includes('mcp__hub__report_understanding'))),
  mcp__hub__agent_status: (ops) => asMember(agentStatusTool(ops)),
  mcp__hub__answer_agent: (ops) => asMember(answerAgentTool(ops)),
  mcp__hub__archive_plan: (ops) => asMember(archivePlanTool(ops)),
  mcp__hub__artifact_create: (ops) => asMember(artifactCreateTool(ops)),
  mcp__hub__artifact_read: (ops) => asMember(artifactReadTool(ops)),
  mcp__hub__artifact_update: (ops) => asMember(artifactUpdateTool(ops)),
  mcp__hub__api_drive: (ops) => asMember(apiDriveTool(ops)),
  mcp__hub__browser_click: (ops) => asMember(browserClickTool(ops)),
  mcp__hub__browser_end_drive: (ops) => asMember(browserEndDriveTool(ops)),
  mcp__hub__browser_navigate: (ops) => asMember(browserNavigateTool(ops)),
  mcp__hub__browser_run_script: (ops) => asMember(browserRunScriptTool(ops)),
  mcp__hub__browser_screenshot: (ops) => asMember(browserScreenshotTool(ops)),
  mcp__hub__browser_snapshot: (ops) => asMember(browserSnapshotTool(ops)),
  mcp__hub__browser_start_drive: (ops) => asMember(browserStartDriveTool(ops)),
  mcp__hub__browser_type: (ops) => asMember(browserTypeTool(ops)),
  mcp__hub__ask_agent: (ops, limits) => asMember(askAgentTool(ops, limits.waitMs)),
  mcp__hub__ask_user_question: (ops, limits) => asMember(askUserQuestionTool(ops, limits.waitMs)),
  mcp__hub__stepper: (ops) => asMember(stepperTool(ops)),
  mcp__hub__change_project: (ops) => asMember(changeProjectTool(ops)),
  mcp__hub__hand_off: (ops) => asMember(handOffTool(ops)),
  mcp__hub__share_file: (ops) => asMember(shareFileTool(ops)),
  mcp__hub__share_image: (ops) => asMember(shareImageTool(ops)),
  mcp__hub__forward_file: (ops) => asMember(forwardFileTool(ops)),
  mcp__hub__forward_image: (ops) => asMember(forwardImageTool(ops)),
  mcp__hub__consult_agent: (ops) => asMember(consultAgentTool(ops)),
  mcp__hub__create_note: (ops) => asMember(createNoteTool(ops)),
  mcp__hub__create_task: (ops) => asMember(createTaskTool(ops)),
  mcp__hub__delete_note: (ops) => asMember(deleteNoteTool(ops)),
  mcp__hub__list_notes: (ops) => asMember(listNotesTool(ops)),
  mcp__hub__propose_notes_cleanup: (ops) => asMember(notesCleanupTool(ops)),
  mcp__hub__read_archived_notes: (ops) => asMember(readArchivedNotesTool(ops)),
  mcp__hub__read_note: (ops) => asMember(readNoteTool(ops)),
  mcp__hub__update_note: (ops) => asMember(updateNoteTool(ops)),
  mcp__hub__dispatch_agent: (ops) => asMember(dispatchAgentTool(ops)),
  mcp__hub__edit_plan: (ops) => asMember(editPlanTool(ops)),
  mcp__hub__create_scheduled_job: (ops) => asMember(createScheduledJobTool(ops)),
  mcp__hub__delete_scheduled_job: (ops) => asMember(deleteScheduledJobTool(ops)),
  mcp__hub__list_scheduled_jobs: (ops) => asMember(listScheduledJobsTool(ops)),
  mcp__hub__preview_schedule: (ops) => asMember(previewScheduleTool(ops)),
  mcp__hub__read_scheduled_job: (ops) => asMember(readScheduledJobTool(ops)),
  mcp__hub__read_scheduled_run: (ops) => asMember(readScheduledRunTool(ops)),
  mcp__hub__read_scheduled_runs: (ops) => asMember(readScheduledRunsTool(ops)),
  mcp__hub__run_scheduled_job_now: (ops) => asMember(runScheduledJobNowTool(ops)),
  mcp__hub__update_scheduled_job: (ops) => asMember(updateScheduledJobTool(ops)),
  mcp__hub__suggest: (ops) => asMember(suggestTool(ops)),
  mcp__hub__kill_agent: (ops) => asMember(killAgentTool(ops)),
  mcp__hub__find_holders: (ops) => asMember(findHoldersTool(ops)),
  mcp__hub__list_agents: (ops) => asMember(listAgentsTool(ops)),
  mcp__hub__list_projects: (ops) => asMember(listProjectsTool(ops)),
  mcp__hub__move_task: (ops) => asMember(moveTaskTool(ops)),
  mcp__hub__pause_agent: (ops) => asMember(pauseAgentTool(ops)),
  mcp__hub__plan_abandon: (ops, _limits, granted) =>
    asMember(planAbandonTool(ops, granted.includes('mcp__hub__plan_abandon'))),
  mcp__hub__plan_answer: (ops, _limits, granted) =>
    asMember(planAnswerTool(ops, granted.includes('mcp__hub__plan_abandon'))),
  mcp__hub__plan_defer: (ops, _limits, granted) =>
    asMember(planDeferTool(ops, granted.includes('mcp__hub__plan_abandon'))),
  mcp__hub__plan_revisit: (ops, _limits, granted) =>
    asMember(planRevisitTool(ops, granted.includes('mcp__hub__plan_abandon'))),
  mcp__hub__plan_revise_parent: (ops) => asMember(planReviseParentTool(ops)),
  mcp__hub__plan_start: (ops, _limits, granted) =>
    asMember(planStartTool(ops, granted.includes('mcp__hub__plan_abandon'))),
  mcp__hub__plan_status: (ops, _limits, granted) =>
    asMember(planStatusTool(ops, granted.includes('mcp__hub__plan_abandon'))),
  mcp__hub__read_aar_pack: (ops) => asMember(readAarPackTool(ops)),
  mcp__hub__recon: (ops) => asMember(reconTool(ops)),
  mcp__hub__read_agent: (ops) => asMember(readAgentTool(ops)),
  mcp__hub__read_board: (ops) => asMember(readBoardTool(ops)),
  mcp__hub__read_cancelled_plans: (ops) => asMember(readCancelledPlansTool(ops)),
  mcp__hub__read_plan: (ops) => asMember(readPlanTool(ops)),
  mcp__hub__read_role: (ops) => asMember(readRoleTool(ops)),
  mcp__hub__read_rule: (ops) => asMember(readRuleTool(ops)),
  mcp__hub__read_runbook: (ops) => asMember(readRunbookTool(ops)),
  mcp__hub__read_task: (ops) => asMember(readTaskTool(ops)),
  mcp__hub__read_tools: (ops) => asMember(readToolsTool(ops)),
  mcp__hub__record_lesson: (ops) => asMember(recordLessonTool(ops)),
  mcp__hub__report_understanding: (ops) => asMember(reportUnderstandingTool(ops)),
  mcp__hub__mark_lesson_applied: (ops) => asMember(markLessonAppliedTool(ops)),
  mcp__hub__review_lesson: (ops) => asMember(reviewLessonTool(ops)),
  mcp__hub__resume_agent: (ops) => asMember(resumeAgentTool(ops)),
  mcp__hub__stop_agent: (ops) => asMember(stopAgentTool(ops)),
  mcp__hub__suggest_hub_change: (ops) => asMember(suggestHubChangeTool(ops)),
  mcp__hub__submit_aar: (ops) => asMember(submitAarTool(ops)),
  mcp__hub__submit_verdict: (ops) => asMember(submitVerdictTool(ops)),
  mcp__hub__unwatch: (ops) => asMember(unwatchTool(ops)),
  mcp__hub__update_task: (ops) => asMember(updateTaskTool(ops)),
  mcp__hub__view_org: (ops) => asMember(viewOrgTool(ops)),
  mcp__hub__wait_for_agents: (ops, limits) => asMember(waitForAgentsTool(ops, limits.waitMs)),
  mcp__hub__watch: (ops) => asMember(watchTool(ops)),
  mcp__hub__list_library_changes: (ops) => asMember(listLibraryChangesTool(ops)),
  mcp__hub__read_library_change: (ops) => asMember(readLibraryChangeTool(ops)),
  mcp__hub__withdraw_library_change: (ops) => asMember(withdrawLibraryChangeTool(ops)),
  mcp__hub__release_library_change: (ops) => asMember(releaseLibraryChangeTool(ops)),
  mcp__hub__write_agent: (ops) => asMember(writeAgentTool(ops)),
  mcp__hub__write_org: (ops) => asMember(writeOrgTool(ops)),
  mcp__hub__write_project: (ops) => asMember(writeProjectTool(ops)),
  mcp__hub__write_role: (ops) => asMember(writeRoleTool(ops)),
  mcp__hub__delete_agent: (ops) => asMember(deleteAgentTool(ops)),
  mcp__hub__delete_role: (ops) => asMember(deleteRoleTool(ops)),
  mcp__hub__delete_rule: (ops) => asMember(deleteRuleTool(ops)),
  mcp__hub__delete_runbook: (ops) => asMember(deleteRunbookTool(ops)),
  mcp__hub__write_rule: (ops) => asMember(writeRuleTool(ops)),
  mcp__hub__write_runbook: (ops) => asMember(writeRunbookTool(ops)),
  mcp__hub__worktree_create: (ops) => asMember(worktreeCreateTool(ops)),
  mcp__hub__worktree_status: (ops) => asMember(worktreeStatusTool(ops)),
  mcp__hub__worktree_remove: (ops) => asMember(worktreeRemoveTool(ops)),
  mcp__hub__git_status: (ops) => asMember(gitStatusTool(ops)),
  mcp__hub__git_diff: (ops) => asMember(gitDiffTool(ops)),
  mcp__hub__git_log: (ops) => asMember(gitLogTool(ops)),
  mcp__hub__git_show: (ops) => asMember(gitShowTool(ops)),
  mcp__hub__git_read: (ops) => asMember(gitReadTool(ops)),
  mcp__hub__git_commit: (ops) => asMember(gitCommitTool(ops)),
  mcp__hub__git_push: (ops) => asMember(gitPushTool(ops)),
  mcp__hub__git_sync: (ops) => asMember(gitSyncTool(ops)),
  mcp__hub__git_merge: (ops) => asMember(gitMergeTool(ops)),
  mcp__hub__git_attach_github: (ops) => asMember(gitAttachGithubTool(ops)),
  mcp__hub__pr_create: (ops) => asMember(prCreateTool(ops)),
  mcp__hub__pr_read: (ops) => asMember(prReadTool(ops)),
  mcp__hub__pr_comment: (ops) => asMember(prCommentTool(ops)),
  mcp__hub__pr_update: (ops) => asMember(prUpdateTool(ops)),
  mcp__hub__pr_merge: (ops) => asMember(prMergeTool(ops)),
  mcp__hub__issue_read: (ops) => asMember(issueReadTool(ops)),
  mcp__hub__issue_list: (ops) => asMember(issueListTool(ops)),
  mcp__hub__issue_comment: (ops) => asMember(issueCommentTool(ops)),
  mcp__hub__issue_create: (ops) => asMember(issueCreateTool(ops)),
  mcp__hub__pr_checks: (ops) => asMember(prChecksTool(ops)),
  mcp__hub__pr_proof: (ops) => asMember(prProofTool(ops)),
  mcp__hub__ci_logs: (ops) => asMember(ciLogsTool(ops)),
  mcp__hub__wait_for_checks: (ops, limits) => asMember(waitForChecksTool(ops, limits.waitMs)),
  mcp__hub__wait_for_run: (ops, limits) => asMember(waitForRunTool(ops, limits.waitMs)),
  mcp__hub__watch_run: (ops) => asMember(watchRunTool(ops)),
  mcp__hub__ci_rerun_failed: (ops) => asMember(ciRerunFailedTool(ops)),
  mcp__hub__pr_list: (ops) => asMember(prListTool(ops)),
  mcp__hub__pr_diff: (ops) => asMember(prDiffTool(ops)),
  mcp__hub__ci_runs: (ops) => asMember(ciRunsTool(ops)),
  mcp__hub__workflow_dispatch: (ops) => asMember(workflowDispatchTool(ops)),
  mcp__hub__services_status: (ops) => asMember(servicesStatusTool(ops)),
  mcp__hub__services_start: (ops) => asMember(servicesStartTool(ops)),
  mcp__hub__ssh: (ops, limits) => asMember(sshTool(ops, limits)),
  mcp__hub__ssh_fetch: (ops, limits) => asMember(sshFetchTool(ops, limits)),
  mcp__hub__ssh_probe: (ops, limits) => asMember(sshProbeTool(ops, limits)),
  mcp__hub__ssh_access_request: (ops, limits) => asMember(sshAccessRequestTool(ops, limits.waitMs)),
  mcp__hub__toolchain_request: (ops) => asMember(toolchainRequestTool(ops)),
};

// The hub tools one run gets, with the timeout the CLI is to enforce on each call.
export interface HubToolSet {
  // the names the CLI knows them by, which the run's tool list carries
  names: Array<HubToolName>;
  tools: Array<HubToolDefinition>;
  timeoutMs: number;
}

// The name the agent's CLI knows a tool by.
const listedName = (definition: HubToolDefinition): string =>
  `mcp__${HUB_SERVER_NAME}__${definition.name}`;

// The granted hub tools (org/reach.ts grantedHubTools), in that order, bound to `ops` and the
// run's limits. `ops` must keep to the same limits (sessions/hubOps.ts).
export const hubToolsFor = (
  granted: Array<HubToolName>,
  ops: HubOps,
  limits: HubToolLimits,
): HubToolSet => ({
  names: granted,
  tools: granted.map((name) => {
    const definition = registry[name](ops, limits, granted);
    if (listedName(definition) !== name) {
      throw new Error(`Hub tool ${name} is registered as ${listedName(definition)}`);
    }
    return definition;
  }),
  timeoutMs: limits.toolTimeoutMs,
});

const notForUse = async (): Promise<never> =>
  Promise.reject(new HubToolError('This copy of the tool only describes it'));

const measuredToolSets = new Map<string, HubToolSet>();

// The same tools with handlers that refuse: what the context breakdown measures, never what runs.
export const hubToolsToMeasure = (
  granted: Array<HubToolName>,
  limits: HubToolLimits,
): HubToolSet => {
  const key = JSON.stringify([granted, limits]);
  const kept = measuredToolSets.get(key);
  if (kept !== undefined) return kept;
  const built = buildToolsToMeasure(granted, limits);
  measuredToolSets.set(key, built);
  return built;
};

const buildToolsToMeasure = (granted: Array<HubToolName>, limits: HubToolLimits): HubToolSet =>
  hubToolsFor(
    granted,
    {
      dispatch: notForUse,
      consult: notForUse,
      wait: notForUse,
      status: notForUse,
      agents: notForUse,
      holders: notForUse,
      kill: notForUse,
      stop: notForUse,
      pause: notForUse,
      resume: notForUse,
      ask: notForUse,
      answer: notForUse,
      questions: notForUse,
      askOwner: notForUse,
      discussFirst: notForUse,
      stepper: notForUse,
      orgChart: notForUse,
      orgAgent: notForUse,
      libraryAgents: notForUse,
      libraryAgent: notForUse,
      libraryRules: notForUse,
      libraryRule: notForUse,
      libraryRunbooks: notForUse,
      libraryRunbook: notForUse,
      libraryRoles: notForUse,
      libraryRole: notForUse,
      libraryProjects: notForUse,
      libraryMcpServers: notForUse,
      changeProject: notForUse,
      shareImage: notForUse,
      shareFile: notForUse,
      artifactCreate: notForUse,
      artifactUpdate: notForUse,
      artifactRead: notForUse,
      forwardImage: notForUse,
      forwardFile: notForUse,
      suggest: notForUse,
      handOff: notForUse,
      proposeLibraryChange: notForUse,
      proposeLibraryDelete: notForUse,
      listLibraryChanges: notForUse,
      readLibraryChange: notForUse,
      withdrawLibraryChange: notForUse,
      releaseLibraryChange: notForUse,
      boardRead: notForUse,
      taskRead: notForUse,
      planRead: notForUse,
      taskAccept: notForUse,
      taskMove: notForUse,
      taskUpdate: notForUse,
      taskCreate: notForUse,
      taskUnderstanding: notForUse,
      taskEscalate: notForUse,
      taskVerdict: notForUse,
      aarRead: notForUse,
      aarSubmit: notForUse,
      recon: notForUse,
      lessonRecord: notForUse,
      lessonReview: notForUse,
      lessonsReviewable: notForUse,
      lessonMarkApplied: notForUse,
      suggestionFile: notForUse,
      planStart: notForUse,
      planAnswer: notForUse,
      planDefer: notForUse,
      planRevisit: notForUse,
      planAbandon: notForUse,
      planStatus: notForUse,
      planReviseParent: notForUse,
      planList: notForUse,
      planEdit: notForUse,
      planArchive: notForUse,
      plansCancelled: notForUse,
      schedulerJobs: notForUse,
      schedulerJob: notForUse,
      schedulerCreate: notForUse,
      schedulerUpdate: notForUse,
      schedulerDelete: notForUse,
      schedulerRunNow: notForUse,
      schedulerPreview: notForUse,
      schedulerRuns: notForUse,
      schedulerRun: notForUse,
      taskWatch: notForUse,
      taskUnwatch: notForUse,
      watchHeld: notForUse,
      git: Object.fromEntries(gitOpNames.map((name) => [name, notForUse])) as unknown as GitOps,
      services: { status: notForUse, start: notForUse },
      browser: {
        startDrive: notForUse,
        navigate: notForUse,
        snapshot: notForUse,
        click: notForUse,
        type: notForUse,
        screenshot: notForUse,
        runScript: notForUse,
        endDrive: notForUse,
      },
      apiDrive: notForUse,
      ssh: notForUse,
      sshFetch: notForUse,
      sshProbe: notForUse,
      sshAccessRequest: notForUse,
      toolchainRequest: notForUse,
      noteCreate: notForUse,
      noteUpdate: notForUse,
      noteArchive: notForUse,
      noteRead: notForUse,
      noteList: notForUse,
      archivedNotesRead: notForUse,
      notesCleanupPropose: notForUse,
    },
    limits,
  );

// The server a run's mcpServers carries, under its name.
export const hubServer = ({
  tools,
  timeoutMs,
}: Omit<HubToolSet, 'names'>): Record<typeof HUB_SERVER_NAME, McpSdkServerConfigWithInstance> => ({
  [HUB_SERVER_NAME]: createSdkMcpServer({
    name: HUB_SERVER_NAME,
    tools,
    timeout: timeoutMs,
  }),
});
