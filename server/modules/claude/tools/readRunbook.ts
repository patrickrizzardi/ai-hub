import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import { projectLines, projectTag, rolesLine } from './libraryText';
import type { HubOps, LibraryItemListEntry, LibraryRunbookEntry } from './contract';
import { escapePromptText } from '../../notes/promptText';
import { textVersion } from '../../library/itemText';

/*
 * read_runbook: the caller's user's runbooks, read only. With no runbookId it lists every runbook
 * of the user's; with one it shows that runbook whole: its text word for word and the agents that
 * get it, read by the resolver the Library pages use (sessions/hubLibrary.ts). Granted by
 * attaching it to the agent (shared/validation/Claude.ts attachedHubTools), and to every session
 * that receives a runbook (org/reach.ts grantedHubTools). Either grant reads every runbook of the
 * owner's, not only the ones the session receives. Changes nothing.
 */

export const READ_RUNBOOK_DESCRIPTION =
  "Read the owner's runbooks. The list shows each runbook's one-line description and project.";

const inputSchema = {
  runbookId: z.number().int().positive().optional().describe("A runbookId from this tool's list"),
};

const listText = (runbooks: Array<LibraryItemListEntry>): string =>
  runbooks.length === 0
    ? 'The owner has no runbooks.'
    : [
        'Runbooks:',
        ...runbooks.map(
          ({ name, id, description, project }) =>
            `- ${escapePromptText(name)} (runbookId ${id}): ${escapePromptText(description ?? '')}${
              project === null ? '' : ` [${projectTag(project)}]`
            }`,
        ),
        '',
        'Call read_runbook again with a runbookId to see one runbook whole.',
      ].join('\n');

const runbookText = (runbook: LibraryRunbookEntry): string =>
  [
    `${escapePromptText(runbook.name)} (runbookId ${runbook.id})`,
    `Description: ${escapePromptText(runbook.description ?? '')}`,
    ...projectLines(runbook.project),
    rolesLine(runbook.roles),
    '',
    'Agents that get it:',
    ...(runbook.agents.length === 0
      ? ['- none']
      : runbook.agents.map(({ name, id }) => `- ${escapePromptText(name)} (agentId ${id})`)),
    '',
    `Content (Version ${textVersion(runbook.content)}; write_runbook edits take it):`,
    '',
    runbook.content,
  ].join('\n');

export const readRunbookTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'read_runbook',
    READ_RUNBOOK_DESCRIPTION,
    inputSchema,
    async ({ runbookId }) => {
      try {
        return toolText(
          runbookId === undefined
            ? listText(await ops.libraryRunbooks())
            : runbookText(await ops.libraryRunbook(runbookId)),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
