import Session from '../../database/models/Session';
import TaskVerification from '../../database/models/TaskVerification';
import { libraryWriteHubTools, verifierSessionHubTools } from '../../../shared/validation/Claude';
import type {
  HubToolName,
  alwaysOnHubTools,
  attachedHubTools,
  libraryChangeHubTools,
} from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import { grantedHubTools } from '../org/reach';

/*
 * The check every attach-granted hub tool (shared/validation/Claude.ts attachedHubTools), and
 * share_image (alwaysOnHubTools, which only an agent that no longer exists loses), makes on each
 * call: the agent must still have the tool. A session's grant is worked out again with each
 * message, but a run already going keeps the tools it was served, so without this check a tool the
 * owner unticked on the agent's Tools tab would keep answering until that run ended. read_runbook
 * is also granted by receiving a runbook, so it is checked against the session's own project.
 */

type AttachedTool =
  | (typeof attachedHubTools)[number]
  | (typeof alwaysOnHubTools)[number]
  | (typeof libraryChangeHubTools)[number];

const WRITE_TOOLS: ReadonlyArray<AttachedTool> = libraryWriteHubTools;

const BOARD_WRITE_TOOLS: ReadonlyArray<AttachedTool> = [
  'mcp__hub__accept_task',
  'mcp__hub__move_task',
  'mcp__hub__update_task',
  'mcp__hub__create_task',
  'mcp__hub__watch',
  'mcp__hub__unwatch',
  'mcp__hub__record_lesson',
  'mcp__hub__submit_aar',
  'mcp__hub__report_understanding',
  'mcp__hub__review_lesson',
  'mcp__hub__mark_lesson_applied',
  'mcp__hub__plan_start',
  'mcp__hub__plan_answer',
  'mcp__hub__plan_defer',
  'mcp__hub__plan_revisit',
  'mcp__hub__plan_abandon',
  'mcp__hub__plan_revise_parent',
  'mcp__hub__edit_plan',
  'mcp__hub__archive_plan',
  'mcp__hub__create_scheduled_job',
  'mcp__hub__update_scheduled_job',
  'mcp__hub__delete_scheduled_job',
  'mcp__hub__run_scheduled_job_now',
];

// The git and GitHub tools that change something (sessions/hubGit.ts); the others only read.
const GIT_WRITE_TOOLS: ReadonlyArray<AttachedTool> = [
  'mcp__hub__worktree_create',
  'mcp__hub__worktree_remove',
  'mcp__hub__git_commit',
  'mcp__hub__git_push',
  'mcp__hub__git_sync',
  'mcp__hub__git_merge',
  'mcp__hub__git_attach_github',
  'mcp__hub__pr_create',
  'mcp__hub__pr_comment',
  'mcp__hub__pr_update',
  'mcp__hub__pr_merge',
  'mcp__hub__issue_comment',
  'mcp__hub__issue_create',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__workflow_dispatch',
];

// The tools the agent's board settings can grant as well (Board.ts boardHeldTools).
const BOARD_HELD_TOOLS: ReadonlyArray<AttachedTool> = [
  'mcp__hub__move_task',
  'mcp__hub__read_board',
  'mcp__hub__read_task',
  'mcp__hub__update_task',
];

const refusedBy = (tool: AttachedTool): string => {
  if (tool === 'mcp__hub__change_project') return 'moves nothing';
  if (tool === 'mcp__hub__services_start') return 'starts nothing';
  if (tool.startsWith('mcp__hub__browser_') || tool === 'mcp__hub__api_drive') {
    return 'drives nothing';
  }
  if (tool === 'mcp__hub__ask_user_question') return 'asks nothing';
  if (tool === 'mcp__hub__stepper') return 'shows nothing';
  if (tool === 'mcp__hub__suggest_hub_change') return 'files nothing';
  if (tool === 'mcp__hub__hand_off') return 'hands nothing off';
  if (tool === 'mcp__hub__artifact_create' || tool === 'mcp__hub__artifact_update') {
    return 'saves nothing';
  }
  if (WRITE_TOOLS.includes(tool)) return 'submits nothing';
  if (tool === 'mcp__hub__withdraw_library_change') return 'withdraws nothing';
  if (tool === 'mcp__hub__release_library_change') return 'releases nothing';
  return BOARD_WRITE_TOOLS.includes(tool) || GIT_WRITE_TOOLS.includes(tool)
    ? 'changes nothing'
    : 'shows nothing';
};

/*
 * The read-only tools served to the session on top of its agent's grant because the hub launched it
 * to verify a card (a taskVerifications row naming this session and this agent, board/verify.ts):
 * verifierSessionHubTools, or none for any other session, the same agent's included.
 */
export const verifierSessionGranted = async ({
  userId,
  agentId,
  sessionId,
}: {
  userId: number;
  agentId: number;
  sessionId: string;
}): Promise<ReadonlyArray<HubToolName>> =>
  (await TaskVerification.count({ where: { userId, agentId, sessionId } })) > 0
    ? verifierSessionHubTools
    : [];

// The project the calling session is in now (null for none), which decides the runbooks it
// receives and so its read_runbook grant (org/reach.ts grantedHubTools).
const sessionProjectId = async (caller: {
  userId: number;
  sessionId: string;
}): Promise<number | null> =>
  (
    await Session.findOne({
      attributes: ['projectId'],
      where: { id: caller.sessionId, userId: caller.userId },
    })
  )?.projectId ?? null;

// Refuses once the agent no longer has the tool, whatever its run was served. A verifier session's
// own reads (verifierSessionGranted) count as the session's grant.
export const stillGranted = async (
  caller: { userId: number; agentId: number; sessionId: string },
  tool: AttachedTool,
): Promise<void> => {
  const [granted, verifierReads] = await Promise.all([
    sessionProjectId(caller).then(async (projectId) =>
      grantedHubTools(caller.userId, caller.agentId, projectId),
    ),
    verifierSessionGranted(caller),
  ]);
  if (!granted.includes(tool) && !verifierReads.includes(tool)) {
    throw new HubToolError(
      `${tool.replace('mcp__hub__', '')} is no longer available to your agent, so it ${refusedBy(tool)}. If you still need it, ask the owner to give it back to you${BOARD_HELD_TOOLS.includes(tool) ? ', or to give you board access' : ''}.`,
    );
  }
};
