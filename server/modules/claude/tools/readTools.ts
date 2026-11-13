import { tool } from '@anthropic-ai/claude-agent-sdk';
import { hubToolGrantPath } from '../../../../shared/validation/Claude';
import type { HubToolGrantPath } from '../../../../shared/validation/Claude';
import type { ToolCatalog } from '../../../../shared/validation/ToolCatalog';
import { toolCatalog } from '../../library/toolCatalog';
import { failure, toolText } from './contract';
import type { ToolText } from './contract';

/*
 * read_tools: every tool the hub offers an agent, read only, grouped as the owner's tool picker
 * groups them (the catalog, library/toolCatalog.ts). Each line has the tool's name, its label, its
 * one-line description and how it is granted. Granted by attaching it to the agent (shared/validation/
 * Claude.ts attachedHubTools). Changes nothing; an agent's tools are set by the owner on the agent's
 * Tools tab and by the org chart lines, and proposed with write_agent.
 */

export const READ_TOOLS_DESCRIPTION =
  "List every tool the hub offers its agents, to help the owner decide which agent should get which. Takes no input. The tools come grouped, the built-in tools first and then the hub's own; each line gives the tool's full name, its friendly label, a one-line description and how it is granted. \"attach\" means the owner ticks it on the agent's Tools tab, or an agent proposes it in the agent's tools with write_agent; \"org lines\" means only the org chart lines grant it, and naming it in an agent's tool list grants nothing; \"notes cleanup session\" means only a notes cleanup session the owner starts is served it, whatever the agent's tools and lines say. A tool's long description is not here, only its one line. Read-only: it changes nothing, and it cannot grant or remove a tool for any agent; the owner ticks tools on an agent's Tools tab or draws org lines, and write_agent proposes an agent's tool list.";

const inputSchema = {};

const grantWords: Record<HubToolGrantPath, string> = {
  lines: 'org lines',
  'cleanup-session': 'notes cleanup session',
  'ssh-access': 'the SSH access the owner gives an agent',
  'ssh-request': 'the owner, unless switched off for the agent',
  'always-on': 'attach',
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

const answer = (): ToolText => {
  try {
    return toolText(listText(toolCatalog()));
  } catch (error) {
    return failure('Read refused', error);
  }
};

export const readToolsTool = (): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('read_tools', READ_TOOLS_DESCRIPTION, inputSchema, async () => Promise.resolve(answer()), {
    annotations: { readOnlyHint: true },
  });
