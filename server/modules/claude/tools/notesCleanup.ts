import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  NOTE_CLEANUP_CHANGES_MAX,
  NOTE_CLEANUP_REASON_MAX,
  NOTE_CLEANUP_SUMMARY_MAX,
} from '../../../../shared/validation/NoteCleanup';
import {
  NOTE_READ_WHEN_MAX,
  NOTE_READ_WHEN_PREFIX,
  NOTE_TITLE_MAX,
} from '../../../../shared/validation/Note';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import { appliesToAnswers, NOTE_BODY_TOKENS_MAX, whoElseActsAnswers } from './noteAnswers';

/*
 * propose_notes_cleanup: served only in a notes cleanup session (shared/validation/NoteCleanup.ts;
 * the op behind it is sessions/hubNoteCleanup.ts). The user, the agent and the project are the
 * calling session's own, so none is an input. The description stands on its own: it assumes the
 * owner has written no rules and no runbooks, and names no hub rule or role.
 */

export const PROPOSE_NOTES_CLEANUP_DESCRIPTION = `Propose a cleanup of the notes you load, for the owner to approve. Only available in a notes cleanup session. It writes the proposal and changes no note: the owner approves or rejects the whole proposal, and nothing changes until they approve. Sending another proposal replaces your earlier one while it is still waiting.

A change names notes from list_notes, any note you can see, including notes other agents wrote (the owner decides). Each note goes in one change only. Three kinds of change:
- "archive": the note is archived (the owner can restore it).
- "merge": one new note with the text you give is written under you, and every note in noteIds is archived. Write the merged note's title and readWhen (up to ${NOTE_TITLE_MAX} and ${NOTE_READ_WHEN_MAX} characters, readWhen starting "${NOTE_READ_WHEN_PREFIX}") and body (up to ${NOTE_BODY_TOKENS_MAX} tokens), and answer appliesTo, whoElseActs and mustNeverBeMissed as create_note does. The merged text must keep every fact still worth keeping.
- "narrow": the note keeps its text and owner and reaches fewer sessions: toRelevance (always-on to relevance), toThisProject (a note of every project to this session's project only), toRole (a note shared with every agent to agents holding one of your roles, by role name) or toOnlyMe (private to its owner). A narrowing that does not shrink who sees the note is refused.

Give each change a reason of one sentence. Up to ${NOTE_CLEANUP_CHANGES_MAX} changes. A refused call saves nothing and says why; fix it and send again. The answer gives your always-on tokens before and after the changes.`;

const noteId = z.number().int().positive();
const reason = z
  .string()
  .describe(`One sentence on why, up to ${NOTE_CLEANUP_REASON_MAX} characters`);

const archiveChange = z.object({
  kind: z.literal('archive'),
  noteId: noteId.describe('The note to archive, from list_notes'),
  reason,
});

const mergeChange = z.object({
  kind: z.literal('merge'),
  noteIds: z.array(noteId).min(2).describe('The notes the merged note replaces: two or more'),
  title: z.string().describe(`The merged note's title, 1 to ${NOTE_TITLE_MAX} characters`),
  readWhen: z
    .string()
    .describe(
      `When to read the merged note, up to ${NOTE_READ_WHEN_MAX} characters, starting "${NOTE_READ_WHEN_PREFIX}"`,
    ),
  body: z.string().describe(`The merged note's text, up to ${NOTE_BODY_TOKENS_MAX} tokens`),
  mustNeverBeMissed: z
    .boolean()
    .describe('true makes the merged note always-on (costs every session), false relevance'),
  appliesTo: z
    .enum(appliesToAnswers)
    .describe('"this-project" for this session\'s project only, "any-project" for every project'),
  whoElseActs: z.enum(whoElseActsAnswers).describe('Who sees the merged note, as in create_note'),
  role: z
    .string()
    .optional()
    .describe(
      'With "agents-sharing-my-role": the name of one of your roles, needed when you hold several',
    ),
  reason,
});

const narrowChange = z.object({
  kind: z.literal('narrow'),
  noteId: noteId.describe('The note to narrow, from list_notes'),
  toRelevance: z.boolean().optional().describe('true: an always-on note becomes a relevance note'),
  toThisProject: z
    .boolean()
    .optional()
    .describe("true: a note of every project becomes one of this session's project only"),
  toRole: z
    .string()
    .optional()
    .describe('The name of one of your roles: the note is shared only with agents holding it'),
  toOnlyMe: z.boolean().optional().describe('true: the note becomes private to its owner'),
  reason,
});

const input = {
  summary: z
    .string()
    .max(NOTE_CLEANUP_SUMMARY_MAX)
    .optional()
    .describe(`What the proposal does overall, up to ${NOTE_CLEANUP_SUMMARY_MAX} characters`),
  changes: z
    .array(z.discriminatedUnion('kind', [archiveChange, mergeChange, narrowChange]))
    .min(1)
    .max(NOTE_CLEANUP_CHANGES_MAX)
    .describe('The changes: archive, merge or narrow'),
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
