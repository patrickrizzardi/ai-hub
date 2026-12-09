import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import { rolesLine } from './libraryText';
import type { HubOps, LibraryAgentEntry, LibraryListEntry, LibraryRef } from './contract';
import { escapePromptText } from '../../notes/promptText';
import { textVersion } from '../../library/itemText';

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
  "Read the owner's agents. Shown whole: the definition (its system prompt) word for word, model, effort, the rules and runbooks it gets, the hub tools it has, every list and setting write_agent replaces as stored (tools, roles, projects, remote MCP servers, hand-attached and excluded rules and runbooks, defaultWatch, boardScope), and what write_agent cannot change: projects through its org group, and boardGrants (the board statuses whose cards it may move out of).";

const inputSchema = {
  agentId: z.number().int().positive().optional().describe("An agentId from this tool's list"),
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
    `Definition (Version ${textVersion(agent.definition)}; write_agent edits take it):`,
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
