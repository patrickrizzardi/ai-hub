import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  NOTE_CLEANUP_CHANGES_MAX,
  NOTE_CLEANUP_REASON_MAX,
  NOTE_CLEANUP_SUMMARY_MAX,
} from '../../../../shared/validation/NoteCleanup';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import { appliesToAnswers, whoElseActsAnswers } from './noteAnswers';

/*
 * propose_notes_cleanup: served only in a notes cleanup session (shared/validation/NoteCleanup.ts;
 * the op behind it is sessions/hubNoteCleanup.ts). The user, the agent and the project are the
 * calling session's own, so none is an input. The description stands on its own: it assumes the
 * owner has written no rules and no runbooks, and names no hub rule or role.
 */

export const PROPOSE_NOTES_CLEANUP_DESCRIPTION = `Propose a cleanup of the notes you load, for the owner to approve. It writes the proposal and changes no note: the owner approves or rejects the whole proposal, and nothing changes until they approve. It is refused outside a notes cleanup session. Sending another proposal replaces your earlier one while it is still waiting.

A change may name any note you can see, including notes other agents wrote (the owner decides). Each note goes in one change only. Three kinds of change:
- "archive": the note is archived (the owner can restore it).
- "merge": one new note with the text you give is written under you, and every note in noteIds is archived. Give its title, readWhen, body, appliesTo, whoElseActs and mustNeverBeMissed as for a new note; its title must not nearly duplicate that of a note you can see that the merge does not replace. The merged text must keep every fact still worth keeping.
- "narrow": the note keeps its text and owner and reaches fewer sessions, by the to… fields. Name at least one; a narrowing that changes nothing, or does not shrink who sees the note, is refused.

A refused call saves nothing and says why; fix it and send again. The answer gives your always-on tokens before and after the changes.`;

const noteId = z.number().int().positive();
const reason = z
  .string()
  .describe(`One sentence on why, up to ${NOTE_CLEANUP_REASON_MAX} characters`);

const archiveChange = z.object({
  kind: z.literal('archive'),
  noteId: noteId.describe('From list_notes'),
  reason,
});

const mergeChange = z.object({
  kind: z.literal('merge'),
  noteIds: z.array(noteId).min(2).describe('The notes the merged note replaces, from list_notes'),
  title: z.string(),
  readWhen: z.string(),
  body: z.string(),
  mustNeverBeMissed: z.boolean(),
  appliesTo: z.enum(appliesToAnswers),
  whoElseActs: z.enum(whoElseActsAnswers),
  role: z.string().optional(),
  reason,
});

const narrowChange = z.object({
  kind: z.literal('narrow'),
  noteId: noteId.describe('From list_notes'),
  toRelevance: z.boolean().optional().describe('true: an always-on note becomes a relevance note'),
  toThisProject: z
    .boolean()
    .optional()
    .describe("true: a global note becomes one of this session's project only"),
  toRole: z
    .string()
    .optional()
    .describe(
      'The name of one of your roles: a note shared with every agent is shared only with agents holding it',
    ),
  toOnlyMe: z
    .boolean()
    .optional()
    .describe('true: the note becomes private to its owner; refused with toRole'),
  reason,
});

const input = {
  summary: z
    .string()
    .max(NOTE_CLEANUP_SUMMARY_MAX)
    .optional()
    .describe('What the proposal does overall'),
  changes: z
    .array(z.discriminatedUnion('kind', [archiveChange, mergeChange, narrowChange]))
    .min(1)
    .max(NOTE_CLEANUP_CHANGES_MAX),
};

const tokens = (count: number): string => `${count}`;

export const notesCleanupTool = (ops: HubOps): ReturnType<typeof tool<typeof input>> =>
  tool(
    'propose_notes_cleanup',
    PROPOSE_NOTES_CLEANUP_DESCRIPTION,
    input,
    async (given): Promise<ToolText> => {
      try {
        const proposed = await ops.notesCleanupPropose(given);
        const { before, after, tokens: budget } = proposed.budget;
        return toolText(
          [
            `Proposal ${proposed.cleanupId} sent to the owner: ${proposed.changeCount} changes touching ${proposed.noteCount} notes. No note has changed, and none will until the owner approves.`,
            `Your always-on notes would use ${tokens(after)} of ${budget === 0 ? 'no budget limit' : `${tokens(budget)} tokens`} (now ${tokens(before)}).`,
          ].join('\n'),
        );
      } catch (error) {
        return failure('Proposal refused', error);
      }
    },
  );
