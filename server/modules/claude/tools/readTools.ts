import { tool } from '@anthropic-ai/claude-agent-sdk';
import { hubToolGrantPath } from '../../../../shared/validation/Claude';
import type { HubToolGrantPath } from '../../../../shared/validation/Claude';
import type { ToolCatalog } from '../../../../shared/validation/ToolCatalog';
import { toolCatalog } from '../../library/toolCatalog';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { LibraryMcpServerEntry } from './libraryMcp';

/*
 * read_tools: every tool the hub offers an agent, read only, grouped as the owner's tool picker
 * groups them (the catalog, library/toolCatalog.ts). Each line has the tool's name, its label, its
 * one-line description and how it is granted. Granted by attaching it to the agent (shared/validation/
 * Claude.ts attachedHubTools). It ends with the owner's remote MCP servers (id, name, url and the tool
 * names their last Test found, never the key), so an agent can find the ids write_agent's mcpServerIds
 * takes. Changes nothing; an agent's tools are set by the owner on the agent's
 * Tools tab and by the org chart lines, and proposed with write_agent.
 */

export const READ_TOOLS_DESCRIPTION =
  'Read-only: lists every tool the hub offers its agents, built-in tools first, each with its full name, label, one-line description and how it is granted. "attach": the owner ticks it on the agent\'s Tools tab, or write_agent proposes it in the agent\'s tools. "org lines": only org chart lines grant it, and naming it in an agent\'s tool list grants nothing. "notes cleanup session": only a notes cleanup session the owner starts is served it. After the tools come the owner\'s remote MCP servers: mcpServerId (what write_agent\'s mcpServerIds takes), name, url and the tool names their last Test found (none when never tested or the Test failed).';

const inputSchema = {};

const grantWords: Record<HubToolGrantPath, string> = {
  lines: 'org lines',
  'cleanup-session': 'notes cleanup session',
  'ssh-access': 'the SSH access the owner gives an agent',
  'ssh-request': 'the owner, unless switched off for the agent',
  'always-on': 'attach',
  'library-changes': 'attach',
  attached: 'attach',
};

// How a listed tool is granted, in the words read_tools prints; an always-on hub tool is not in the
// catalog, and a built-in tool is ticked on the Tools tab like an attached one.
const grantOf = (name: string): string => {
  const path = hubToolGrantPath(name);
  return path === undefined ? 'attach' : grantWords[path];
};

const listText = (catalog: ToolCatalog): string =>
  catalog.groups
    .flatMap(({ label, tools }) => [
      `${label}:`,
      ...tools.map(
        ({ name, label: toolLabel, description }) =>
          `- ${name} (${toolLabel}): ${description}. Granted by: ${grantOf(name)}`,
      ),
      '',
    ])
    .join('\n')
    .trimEnd();

const mcpText = (servers: Array<LibraryMcpServerEntry>): string =>
  servers.length === 0
    ? 'Remote MCP servers: the owner has none.'
    : [
        'Remote MCP servers (attach with write_agent mcpServerIds; an attached server gives the agent its tools as mcp__<name>__<tool>):',
        ...servers.map(
          ({ id, name, url, toolNames }) =>
            `- ${name} (mcpServerId ${id}; ${url}): tools from the last test: ${toolNames.length === 0 ? 'none known' : toolNames.join(', ')}`,
        ),
      ].join('\n');

const answer = async (ops: HubOps): Promise<ToolText> => {
  try {
    return toolText(`${listText(toolCatalog())}\n\n${mcpText(await ops.libraryMcpServers())}`);
  } catch (error) {
    return failure('Read refused', error);
  }
};

export const readToolsTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('read_tools', READ_TOOLS_DESCRIPTION, inputSchema, async () => answer(ops), {
    annotations: { readOnlyHint: true },
  });
