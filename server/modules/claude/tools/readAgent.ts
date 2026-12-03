import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import { rolesLine } from './libraryText';
import type { HubOps, LibraryAgentEntry, LibraryListEntry, LibraryRef } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * read_agent: the caller's user's agents, read only, for an agent that wants to know what another
 * agent is. With no agentId it lists every agent of the user's; with one it shows that agent whole:
 * its definition word for word, its model and effort, the rules and runbooks it gets (the resolver
 * the Library pages use, sessions/hubLibrary.ts), and every list and setting write_agent replaces as
 * it is stored, so a proposal starts from the current values, and its board edit access (boardGrants),
 * which only the owner sets. Granted by attaching it to the agent
 * (shared/validation/Claude.ts attachedHubTools). Changes nothing.
 */

export const READ_AGENT_DESCRIPTION =
  "Read the agents in the owner's library. With no agentId it lists every agent: its agentId, name and one-line description. With an agentId it shows that agent whole: its description, its definition (its own system prompt) word for word, its model and effort, the rules and runbooks it gets, the hub tools it has, and every list and setting write_agent replaces as it is now (tools, roles, projects attached by hand, remote MCP servers, rules and runbooks attached by hand, excluded rules and runbooks, defaultWatch, and boardScope, its board read access), each with its ids, the further projects it may use through the org group its seat is in (write_agent does not change them: the owner links projects to a group), and its board edit access (boardGrants: the task board statuses whose cards it may move out of, or none), which only the owner sets and write_agent cannot change. Read-only: it changes nothing; write_agent proposes changes and delete_agent a delete.";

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
            `- ${escapePromptText(name)} (agentId ${id})${description === null ? '' : `: ${escapePromptText(description)}`}`,
        ),
        '',
        'Call read_agent again with an agentId to see one agent whole.',
      ].join('\n');

const refsText = (items: Array<LibraryRef>, idName: string): Array<string> =>
  items.length === 0
    ? ['- none']
    : items.map(({ name, id }) => `- ${escapePromptText(name)} (${idName} ${id})`);

const listedOrNone = (names: Array<string>): string =>
  names.length === 0 ? 'none' : names.join(', ');

const refsOrNone = (items: Array<LibraryRef>, idName: string): string =>
  listedOrNone(items.map(({ name, id }) => `${escapePromptText(name)} (${idName} ${id})`));

const agentText = (agent: LibraryAgentEntry): string =>
  [
    `${escapePromptText(agent.name)} (agentId ${agent.id})`,
    `Description: ${agent.description === null ? 'none' : escapePromptText(agent.description)}`,
    `Model: ${agent.model}`,
    `Effort: ${agent.effort}`,
    `Tools: ${listedOrNone(agent.tools)}`,
    `Hub tools it has: ${listedOrNone(agent.hubTools)}`,
    `Projects: ${refsOrNone(agent.projects, 'projectId')}`,
    `Projects through its org group: ${refsOrNone(agent.groupProjects, 'projectId')}`,
    `Remote MCP servers: ${refsOrNone(agent.mcpServers, 'mcpServerId')}`,
    rolesLine(agent.roles),
    `Rules attached by hand: ${refsOrNone(agent.handRules, 'ruleId')}`,
    `Runbooks attached by hand: ${refsOrNone(agent.handRunbooks, 'runbookId')}`,
    `Excluded rules: ${refsOrNone(agent.excludedRules, 'ruleId')}`,
    `Excluded runbooks: ${refsOrNone(agent.excludedRunbooks, 'runbookId')}`,
    `Default watch: ${agent.defaultWatch}`,
    `Board read access (boardScope): ${agent.boardScope}`,
    `Board edit access (boardGrants): ${listedOrNone(agent.boardGrants)}`,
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
