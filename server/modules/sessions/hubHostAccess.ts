import { serverToolShortName } from '../../../shared/validation/Claude';
import type { ServerToolName } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { assertServerCall } from '../hostAccess/serverCall';

/*
 * The hub operation behind the server tools (claude/tools/serverTools.ts), bound to the calling
 * session's user and agent. Every call checks the user's grant again (hostAccess/serverCall.ts),
 * which refuses before anything else; a granted call is then refused as not built yet, since the
 * tools are stubs for now, and nothing runs on any server.
 */
export const hostAccessOps = (
  caller: HubCaller & { agentId: number },
): Pick<HubOps, 'serverAccess'> => ({
  serverAccess: async (tool: ServerToolName, serverId: number | null) => {
    await assertServerCall(caller, tool, serverId);
    throw new HubToolError(
      `${serverToolShortName(tool)} is not built yet in this hub, so it ran nothing.`,
    );
  },
});
