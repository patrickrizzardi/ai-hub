import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { serverToolShortName } from '../../../../shared/validation/Claude';
import type { ServerToolName } from '../../../../shared/validation/Claude';
import { failure } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * The three server tools (shared/validation/Claude.ts serverTools), registered as stubs: each checks
 * the user's grant for the agent (sessions/hubHostAccess.ts over hostAccess/serverCall.ts), which
 * refuses an agent with no active grant for the server, an observe grant for server_run, or a user
 * with SSH switched off, and then refuses because the tool is not built yet. Nothing runs on any
 * server. The real handlers replace the stubs.
 *
 * Granted only by the user's per-server grants, never by the tool list or the org chart.
 */

const NOT_BUILT = 'is not built yet in this hub, so it does nothing. Do not retry it.';

const NEEDS_SSH =
  'It also needs SSH access switched on for your user; with it off every server tool is refused.';

const GRANTED_BY =
  "Only the user's grant gives it (an agent cannot add it to itself with write_agent), on the agent's Tools tab, for one server and for a time.";

const DESCRIPTIONS: Record<ServerToolName, string> = {
  mcp__hub__server_list: `List the servers you hold an active grant for. It ${NOT_BUILT} ${GRANTED_BY} ${NEEDS_SSH} Takes no input and changes nothing.`,
  mcp__hub__server_observe: `Read the state of one server you hold an active grant for. It ${NOT_BUILT} ${GRANTED_BY} ${NEEDS_SSH} Changes nothing. Take the server id from server_list.`,
  mcp__hub__server_run: `Run one command on one server you hold an admin grant for. It ${NOT_BUILT} ${GRANTED_BY} ${NEEDS_SSH} Take the server id from server_list. An observe grant does not allow it.`,
};

const serverIdInput = {
  serverId: z
    .number()
    .int()
    .positive()
    .describe(
      'Required. The id of the server, as server_list gives it; you must hold an active grant for that server (admin for server_run)',
    ),
};

const handlerOf =
  (ops: HubOps, name: ServerToolName) =>
  async (input: { serverId?: number }): Promise<ToolText> => {
    try {
      return await ops.serverAccess(name, input.serverId ?? null);
    } catch (error) {
      return failure('Server access refused', error);
    }
  };

export const serverListTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    serverToolShortName('mcp__hub__server_list'),
    DESCRIPTIONS['mcp__hub__server_list'],
    {},
    async () => handlerOf(ops, 'mcp__hub__server_list')({}),
  );

export const serverObserveTool = (ops: HubOps): ReturnType<typeof tool<typeof serverIdInput>> =>
  tool(
    serverToolShortName('mcp__hub__server_observe'),
    DESCRIPTIONS['mcp__hub__server_observe'],
    serverIdInput,
    handlerOf(ops, 'mcp__hub__server_observe'),
  );

export const serverRunTool = (ops: HubOps): ReturnType<typeof tool<typeof serverIdInput>> =>
  tool(
    serverToolShortName('mcp__hub__server_run'),
    DESCRIPTIONS['mcp__hub__server_run'],
    serverIdInput,
    handlerOf(ops, 'mcp__hub__server_run'),
  );
