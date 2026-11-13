import type { HubAdminOnlyTool } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { stillGranted } from './hubGrant';

/*
 * The hub operation behind the host access tools (claude/tools/hostAccess.ts), bound to the calling
 * session's user and agent. Every call checks the grant again (hubGrant.ts stillGranted), which
 * refuses an agent whose user is not the hub admin, or who unticked the tool mid-run, before
 * anything else. The tools are stubs for now: a granted call is then refused as not built yet, and
 * nothing runs on the host.
 */
export const hostAccessOps = (
  caller: HubCaller & { agentId: number },
): Pick<HubOps, 'hostAccess'> => ({
  hostAccess: async (tool: HubAdminOnlyTool) => {
    await stillGranted(caller, tool);
    throw new HubToolError(
      `${tool.replace('mcp__hub__', '')} is not built yet in this hub, so it ran nothing.`,
    );
  },
});
