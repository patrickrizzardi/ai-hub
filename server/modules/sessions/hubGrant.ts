import type { attachedHubTools } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import { grantedHubTools } from '../org/reach';

/*
 * The check every attach-granted hub tool (shared/validation/Claude.ts attachedHubTools) makes on
 * each call: the agent must still have the tool. A session reads its grant once, when it starts, so
 * without this check a tool the owner unticked on the agent's Tools tab would keep answering until
 * the session ended.
 */

type AttachedTool = (typeof attachedHubTools)[number];

const WRITE_TOOLS: ReadonlyArray<AttachedTool> = [
  'mcp__hub__write_agent',
  'mcp__hub__write_role',
  'mcp__hub__write_rule',
  'mcp__hub__write_runbook',
];

// Refuses once the agent no longer has the tool, whatever its session started with.
export const stillGranted = async (
  { userId, agentId }: { userId: number; agentId: number },
  tool: AttachedTool,
): Promise<void> => {
  if (!(await grantedHubTools(userId, agentId)).includes(tool)) {
    const refused = WRITE_TOOLS.includes(tool) ? 'submits nothing' : 'shows nothing';
    throw new HubToolError(
      `${tool.replace('mcp__hub__', '')} is no longer attached to your agent, so it ${refused}. The owner can attach it again on your Tools tab.`,
    );
  }
};
