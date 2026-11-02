import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, rolesLine, toolText } from './contract';
import type { HubOps, LibraryAgentEntry, LibraryListEntry, LibraryRef } from './contract';

/*
 * read_agent: the caller's user's agents, read only, for an agent that wants to know what another
 * agent is. With no agentId it lists every agent of the user's; with one it shows that agent whole:
 * its definition word for word, its model and effort, its tools, and the rules and runbooks it
 * gets, read by the same resolver the Library pages use (sessions/hubLibrary.ts). Granted by
 * attaching it to the agent (shared/validation/Claude.ts attachedHubTools). Changes nothing.
 */

export const READ_AGENT_DESCRIPTION =
  "Read the agents in the owner's library. With no agentId it lists every agent: its agentId, name and one-line description. With an agentId it shows that agent whole: its description, its definition (its own system prompt) word for word, its default model and effort, its tools and hub tools, its roles, the rules and runbooks it gets, and the projects it may be started in. Use it to see how an agent is set up or what it has been told. Read-only: it changes nothing; write_agent proposes changes and delete_agent a delete.";

const inputSchema = {
  agentId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('An agent to show whole; leave out for the list of agents'),
};

const listText = (agents: Array<LibraryListEntry>): string =>
  agents.length === 0
    ? 'The owner has no agents.'
    : [
        'Agents:',
        ...agents.map(
          ({ name, id, description }) =>
            `- ${name} (agentId ${id})${description === null ? '' : `: ${description}`}`,
        ),
        '',
        'Call read_agent again with an agentId to see one agent whole.',
      ].join('\n');

const refsText = (items: Array<LibraryRef>, idName: string): Array<string> =>
  items.length === 0 ? ['- none'] : items.map(({ name, id }) => `- ${name} (${idName} ${id})`);

const listedOrNone = (names: Array<string>): string =>
  names.length === 0 ? 'none' : names.join(', ');

const agentText = (agent: LibraryAgentEntry): string =>
  [
    `${agent.name} (agentId ${agent.id})`,
    `Description: ${agent.description ?? 'none'}`,
    `Model: ${agent.model}`,
    `Effort: ${agent.effort}`,
    `Tools: ${listedOrNone(agent.tools)}`,
    `Hub tools: ${listedOrNone(agent.hubTools)}`,
    `Projects: ${listedOrNone(agent.projects)}`,
    rolesLine(agent.roles),
    '',
    'Rules it gets:',
    ...refsText(agent.rules, 'ruleId'),
    '',
    'Runbooks it gets:',
    ...refsText(agent.runbooks, 'runbookId'),
    '',
    'Definition:',
    '',
    agent.definition,
  ].join('\n');

export const readAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'read_agent',
    READ_AGENT_DESCRIPTION,
    inputSchema,
    async ({ agentId }) => {
      try {
        return toolText(
          agentId === undefined
            ? listText(await ops.libraryAgents())
            : agentText(await ops.libraryAgent(agentId)),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
