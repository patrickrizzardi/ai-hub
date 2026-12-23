import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { HolderQuery } from '../../../../shared/validation/Holders';
import { escapePromptText } from '../../notes';
import { failure, HubToolError, toolText } from './contract';
import type { HubOps } from './contract';

const FIND_HOLDERS_DESCRIPTION =
  "Find the agents you may dispatch that have a tool, a remote MCP server or SSH access (read-only). Give exactly one of tool, mcpServer or sshLevel. Answers each one's agentId and name from its grants now; list_agents shows every agent you may dispatch.";

const inputSchema = {
  tool: z
    .string()
    .optional()
    .describe('A hub tool such as git_merge, or an SDK tool such as Bash or WebSearch'),
  mcpServer: z.string().optional().describe("A remote MCP server's name, as the owner gave it"),
  sshLevel: z
    .enum(['observe', 'admin'])
    .optional()
    .describe('observe finds agents with SSH access at observe or admin; admin only admin'),
};

const queryOf = (input: {
  tool?: string | undefined;
  mcpServer?: string | undefined;
  sshLevel?: 'observe' | 'admin' | undefined;
}): HolderQuery => {
  const given: Array<HolderQuery> = [
    ...(input.tool === undefined ? [] : [{ kind: 'tool' as const, name: input.tool }]),
    ...(input.mcpServer === undefined
      ? []
      : [{ kind: 'mcpServer' as const, name: input.mcpServer }]),
    ...(input.sshLevel === undefined ? [] : [{ kind: 'sshLevel' as const, level: input.sshLevel }]),
  ];
  const [only] = given;
  if (only === undefined || given.length > 1) {
    throw new HubToolError('Give exactly one of tool, mcpServer or sshLevel');
  }
  return only;
};

const askedText = (query: HolderQuery): string => {
  if (query.kind === 'tool') return `the tool ${escapePromptText(query.name)}`;
  if (query.kind === 'mcpServer') return `the MCP server ${escapePromptText(query.name)}`;
  return `SSH access at ${query.level}`;
};

export const findHoldersTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'find_holders',
    FIND_HOLDERS_DESCRIPTION,
    inputSchema,
    async (input) => {
      try {
        const query = queryOf(input);
        const answer = await ops.holders(query);
        if (!answer.ok) throw new HubToolError(answer.refusal);
        return toolText(
          answer.agents.length === 0
            ? `None of the agents you may dispatch has ${askedText(query)}.`
            : [
                `Agents you may dispatch that have ${askedText(query)}:`,
                ...answer.agents.map(
                  ({ agentId, name }) => `- ${escapePromptText(name)} (agentId ${agentId})`,
                ),
              ].join('\n'),
        );
      } catch (error) {
        return failure('Find refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
