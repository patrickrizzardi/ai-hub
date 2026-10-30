import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import type {
  AnyZodRawShape,
  McpSdkServerConfigWithInstance,
  SdkMcpToolDefinition,
} from '@anthropic-ai/claude-agent-sdk';
import { isHubTool } from '../../../../shared/validation/Claude';
import type { HubToolName } from '../../../../shared/validation/Claude';
import { agentStatusTool } from './agentStatus';
import { answerAgentTool, askAgentTool } from './askAgent';
import { consultAgentTool } from './consultAgent';
import { HubToolError } from './contract';
import type { HubOps } from './contract';
import { dispatchAgentTool } from './dispatchAgent';
import type { HubToolLimits } from './settings';
import { stopAgentTool } from './stopAgent';
import { waitForAgentsTool } from './waitForAgents';

/*
 * Every tool the hub itself serves to agents, in one place: each tool's file holds its description
 * and handler, and this registry names them and builds the set one run gets. A new hub tool is a
 * file here, a line in `registry`, and its name in hubTools (shared/validation/Claude.ts), which is
 * also what an agent lists to be given it.
 *
 * The tools are served by an in-process SDK MCP server named `hub`, built fresh for every run
 * (claude/execute.ts) from tools already bound to the calling session: the handlers run in the hub
 * process with the hub's privileges and reach the agent's confined CLI over its own stdio, so the
 * sandbox needs no route to the hub. Only the tools the agent lists are built, and the CLI runs
 * only names in the run's allowedTools, which mirrors the same list.
 *
 * One timeout covers every call of every hub tool, fixed for the run when its tools are built
 * (settings.ts), and it travels with the tools (HubToolSet) to the server that enforces it. alwaysLoad keeps the tools in the
 * first request rather than behind tool search, should the CLI turn tool search on.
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

const registry: Record<HubToolName, (ops: HubOps, limits: HubToolLimits) => HubToolDefinition> = {
  mcp__hub__agent_status: (ops) => asMember(agentStatusTool(ops)),
  mcp__hub__answer_agent: (ops) => asMember(answerAgentTool(ops)),
  mcp__hub__ask_agent: (ops, limits) => asMember(askAgentTool(ops, limits.waitMs)),
  mcp__hub__consult_agent: (ops) => asMember(consultAgentTool(ops)),
  mcp__hub__dispatch_agent: (ops) => asMember(dispatchAgentTool(ops)),
  mcp__hub__stop_agent: (ops) => asMember(stopAgentTool(ops)),
  mcp__hub__wait_for_agents: (ops, limits) => asMember(waitForAgentsTool(ops, limits.waitMs)),
};

// The hub tools one run gets, with the timeout the CLI is to enforce on each call.
export interface HubToolSet {
  tools: Array<HubToolDefinition>;
  timeoutMs: number;
}

// The name the agent's CLI knows a tool by, the one an agent's tool list holds.
const listedName = (definition: HubToolDefinition): string =>
  `mcp__${HUB_SERVER_NAME}__${definition.name}`;

// The hub tools in an agent's tool list, in its order, bound to `ops` and the run's limits; no
// tools when it lists none. `ops` must keep to the same limits (sessions/hubOps.ts).
export const hubToolsFor = (
  tools: Array<string>,
  ops: HubOps,
  limits: HubToolLimits,
): HubToolSet => ({
  tools: tools.filter(isHubTool).map((name) => {
    const definition = registry[name](ops, limits);
    if (listedName(definition) !== name) {
      throw new Error(`Hub tool ${name} is registered as ${listedName(definition)}`);
    }
    return definition;
  }),
  timeoutMs: limits.toolTimeoutMs,
});

const notForUse = async (): Promise<never> =>
  Promise.reject(new HubToolError('This copy of the tool only describes it'));

// The same tools with handlers that refuse: what the context breakdown measures, never what runs.
export const hubToolsToMeasure = (tools: Array<string>, limits: HubToolLimits): HubToolSet =>
  hubToolsFor(
    tools,
    {
      dispatch: notForUse,
      consult: notForUse,
      wait: notForUse,
      status: notForUse,
      stop: notForUse,
      ask: notForUse,
      answer: notForUse,
      questions: notForUse,
    },
    limits,
  );

// The server a run's mcpServers carries, under its name.
export const hubServer = ({
  tools,
  timeoutMs,
}: HubToolSet): Record<typeof HUB_SERVER_NAME, McpSdkServerConfigWithInstance> => ({
  [HUB_SERVER_NAME]: createSdkMcpServer({
    name: HUB_SERVER_NAME,
    tools,
    timeout: timeoutMs,
    alwaysLoad: true,
  }),
});
