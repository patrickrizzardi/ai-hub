import { tool } from '@anthropic-ai/claude-agent-sdk';
import type { HubAdminOnlyTool } from '../../../../shared/validation/Claude';
import { failure } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * The four host access tools (shared/validation/Claude.ts hubAdminOnlyTools), registered as stubs:
 * each checks the grant (sessions/hubHostAccess.ts, which refuses any agent whose user is not the
 * hub admin or that no longer has the tool ticked) and then refuses because the tool is not built
 * yet. Nothing runs on the host. The real handlers replace the stubs.
 *
 * Granted by attaching it to the agent, and only the hub admin can (hostAccess/hubAdmin.ts).
 */

const NOT_BUILT = 'is not built yet in this hub, so it does nothing. Do not retry it.';

const HOST_ACCESS_DESCRIPTIONS: Record<HubAdminOnlyTool, string> = {
  mcp__hub__host_observe: `Read the hub's host. It ${NOT_BUILT} Only an agent of the hub admin user can hold it, and the admin ticks it on the agent's Tools tab; an agent cannot add it to itself with write_agent. Takes no input and changes nothing.`,
  mcp__hub__host_admin_run: `Run a command on the hub's host in an admin host session. It ${NOT_BUILT} Only an agent of the hub admin user can hold it, and the admin ticks it on the agent's Tools tab; an agent cannot add it to itself with write_agent. Takes no input and changes nothing.`,
  mcp__hub__host_admin_status: `Show the state of your admin host session. It ${NOT_BUILT} Only an agent of the hub admin user can hold it, and the admin ticks it on the agent's Tools tab; an agent cannot add it to itself with write_agent. Takes no input and changes nothing.`,
  mcp__hub__host_admin_end: `End your admin host session. It ${NOT_BUILT} Only an agent of the hub admin user can hold it, and the admin ticks it on the agent's Tools tab; an agent cannot add it to itself with write_agent. Takes no input and changes nothing.`,
};

const inputSchema = {};

export const hostAccessTool = (
  ops: HubOps,
  name: HubAdminOnlyTool,
): ReturnType<typeof tool<typeof inputSchema>> => {
  const shortName = name.replace('mcp__hub__', '');
  return tool(
    shortName,
    HOST_ACCESS_DESCRIPTIONS[name],
    inputSchema,
    async (): Promise<ToolText> => {
      try {
        return await ops.hostAccess(name);
      } catch (error) {
        return failure('Host access refused', error);
      }
    },
  );
};
