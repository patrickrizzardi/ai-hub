import type { alwaysOnHubTools, attachedHubTools } from '../../../shared/validation/Claude';
import { isHubAdminOnlyTool } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import { hostToolRefusalFor } from '../hostAccess/hostToolGrant';
import { grantedHubTools } from '../org/reach';

/*
 * The check every attach-granted hub tool (shared/validation/Claude.ts attachedHubTools), and
 * share_image (alwaysOnHubTools, which only an agent that no longer exists loses), makes on each
 * call: the agent must still have the tool. A session's grant is worked out again with each
 * message, but a run already going keeps the tools it was served, so without this check a tool the
 * owner unticked on the agent's Tools tab would keep answering until that run ended. A host access
 * tool (hubAdminOnlyTools) is refused with its reason for any user but the hub admin, so a run that
 * was served one before the admin was changed or unset cannot use it.
 */

type AttachedTool = (typeof attachedHubTools)[number] | (typeof alwaysOnHubTools)[number];

const WRITE_TOOLS: ReadonlyArray<AttachedTool> = [
  'mcp__hub__delete_agent',
  'mcp__hub__delete_role',
  'mcp__hub__delete_rule',
  'mcp__hub__delete_runbook',
  'mcp__hub__write_agent',
  'mcp__hub__write_org',
  'mcp__hub__write_project',
  'mcp__hub__write_role',
  'mcp__hub__write_rule',
  'mcp__hub__write_runbook',
];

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
  'mcp__hub__plan_start',
  'mcp__hub__plan_answer',
  'mcp__hub__plan_defer',
  'mcp__hub__plan_revisit',
  'mcp__hub__plan_abandon',
  'mcp__hub__plan_revise_parent',
  'mcp__hub__edit_plan',
  'mcp__hub__archive_plan',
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
];

// The tools the agent's board settings can grant as well (Board.ts boardHeldTools).
const BOARD_HELD_TOOLS: ReadonlyArray<AttachedTool> = [
  'mcp__hub__move_task',
  'mcp__hub__read_board',
  'mcp__hub__read_task',
];

const refusedBy = (tool: AttachedTool): string => {
  if (tool === 'mcp__hub__change_project') return 'moves nothing';
  if (tool === 'mcp__hub__services_start') return 'starts nothing';
  if (tool === 'mcp__hub__ask_user_question') return 'asks nothing';
  if (isHubAdminOnlyTool(tool)) return 'runs nothing';
  if (WRITE_TOOLS.includes(tool)) return 'submits nothing';
  return BOARD_WRITE_TOOLS.includes(tool) || GIT_WRITE_TOOLS.includes(tool)
    ? 'changes nothing'
    : 'shows nothing';
};

// Refuses once the agent no longer has the tool, whatever its run was served.
export const stillGranted = async (
  { userId, agentId }: { userId: number; agentId: number },
  tool: AttachedTool,
): Promise<void> => {
  if (!(await grantedHubTools(userId, agentId)).includes(tool)) {
    const hostRefusal = isHubAdminOnlyTool(tool) ? hostToolRefusalFor(userId) : null;
    if (hostRefusal !== null) {
      throw new HubToolError(
        `${tool.replace('mcp__hub__', '')} is refused, so it ${refusedBy(tool)}: ${hostRefusal}.`,
      );
    }
    throw new HubToolError(
      `${tool.replace('mcp__hub__', '')} is no longer attached to your agent, so it ${refusedBy(tool)}. The owner can attach it again on your Tools tab${BOARD_HELD_TOOLS.includes(tool) ? ', or give you board access on your Board tab' : ''}.`,
    );
  }
};
