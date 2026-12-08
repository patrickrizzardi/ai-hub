import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { NOTE_ARCHIVE_REASON_MAX } from '../../../../shared/validation/Note';
import { TEXT_EDIT_CALL_MAX } from '../../../../shared/validation/TextEdit';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import {
  appliesToAnswers,
  howLongTrueAnswers,
  neededByAnswers,
  whoElseActsAnswers,
} from './noteAnswers';
import type { NoteDetail, NoteShown, NoteWritten } from './noteOps';

/*
 * The note tools: create_note, update_note, delete_note, read_note and list_notes, which every
 * agent has (shared/validation/Claude.ts alwaysOnHubTools), and read_archived_notes, which the
 * owner attaches. The ops behind them (sessions/hubNotes.ts) take the user, the agent and the
 * project from the calling session, so none of those is an input here. A note's text goes back to
 * the model in a tool result, and another agent may have written it, so a `</system-reminder>` or
 * `<hub-message>` in it would pose as the hub's own marker. Every note text in these results goes
 * through titleText, readWhenText or bodyText below (the escaping a prompt gets,
 * notes/promptText.ts); the stored note is unchanged.
 *
 * The descriptions stand on their own: they assume the owner has written no rules and no
 * runbooks, and name no hub rule or role.
 */

export const CREATE_NOTE_DESCRIPTION = `Save a new note of your own; answers with the note as saved. Notes are for agents: what people need goes in the project's own files. It cannot write a note for another agent.`;

export const UPDATE_NOTE_DESCRIPTION = `Change one of your own notes, from the version you read. Replaces only the fields you give and keeps the rest; answers with the note as saved. A call that gives no field to change is refused. If the note changed since your version, the update is refused naming both versions: read the note again and redo the edit. The changed note gets every check a new note gets; for an always-on note only the growth over its current header counts toward the budget. It cannot archive a note or change its owner.`;

export const DELETE_NOTE_DESCRIPTION = `Archive one of your own notes: it reaches no session from then on and its text is kept. Nothing is deleted: the owner can restore an archived note, and read_archived_notes reads yours. The hub records the reason with you as the archiver, and the owner reads both beside the note. Answers with the note's id and token cost, as stored.`;

export const READ_NOTE_DESCRIPTION = `Read one note whole, with its body.`;

export const LIST_NOTES_DESCRIPTION = `List the notes you can see, one line each, with no body. A line also shows whether you own the note and its token costs (header and content) when measured.`;

export const READ_ARCHIVED_NOTES_DESCRIPTION = `Read your own archived notes of this session's project and the global ones, archived by delete_note, by the owner or by expiry. Each also shows who archived it, when and why: you, the owner or the hub's expiry pass, with the reason when one was recorded. A note that is not yours, not archived, or in another project answers that there is no such note. It changes nothing, restores nothing (the owner restores notes; to bring one back, write a new one) and does not confirm the note.`;

const noteId = z.number().int().positive();

const createInput = {
  title: z.string(),
  body: z.string().describe('Markdown'),
  readWhen: z.string(),
  neededBy: z
    .enum(neededByAnswers)
    .describe('"people" is refused with nothing saved; "agents" goes on'),
  howLongTrue: z.enum(howLongTrueAnswers).describe('"short-lived" needs expiresAt'),
  expiresAt: z
    .string()
    .optional()
    .describe(
      'When a short-lived note stops being true: an ISO time in the future, such as 2026-11-02T09:00:00Z. Refused with "lasting" or a time already past',
    ),
  appliesTo: z.enum(appliesToAnswers),
  whoElseActs: z.enum(whoElseActsAnswers),
  role: z.string().optional(),
  mustNeverBeMissed: z.boolean(),
};

const updateInput = {
  noteId: noteId.describe('The note to change, from list_notes or read_note; it must be yours'),
  version: z.number().int().positive().describe('The version you read; an older one is refused'),
  title: z.string().optional(),
  readWhen: z.string().optional(),
  body: z
    .string()
    .optional()
    .describe('Replaces the whole body; for a small change use edits. Refused with edits'),
  edits: z
    .array(
      z.object({
        oldText: z.string().min(1).describe('Matched literally, character for character'),
        newText: z.string().describe('An empty string deletes the match'),
        replaceAll: z
          .boolean()
          .optional()
          .describe('true replaces every occurrence; left out, oldText must occur exactly once'),
      }),
    )
    .min(1)
    .max(TEXT_EDIT_CALL_MAX)
    .optional()
    .describe(
      'Exact-text replacements of part of the body, applied in order, each to the result of the one before, starting from the body at the version you sent. An edit that matches nowhere, or more than once without replaceAll, refuses the whole call, naming its position (from 0) and the match count; the note stays as it was',
    ),
  expiresAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      'An ISO time in the future sets the expiry (a time already past is refused); null clears it so the note lasts',
    ),
  appliesTo: z.enum(appliesToAnswers).optional(),
  whoElseActs: z.enum(whoElseActsAnswers).optional(),
  role: z.string().optional(),
  mustNeverBeMissed: z.boolean().optional(),
};

const idInput = { noteId: noteId.describe('From list_notes') };

const deleteInput = {
  noteId: noteId.describe('From list_notes; it must be yours'),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(NOTE_ARCHIVE_REASON_MAX)
    .describe('Why you archive it; the owner reads it beside the archived note'),
};

const archivedInput = {
  noteId: noteId
    .optional()
    .describe(
      "From this tool's list. Left out, lists your archived notes; given, reads that one whole",
    ),
};

const whoSees = (note: NoteShown): string => {
  if (note.share === 'all') return 'every agent';
  if (note.share === 'none') return 'only you';
  return `agents holding ${note.roleNames.map((name) => `"${escapePromptText(name)}"`).join(' or ')}`;
};

const placeText = (note: NoteShown): string =>
  `${note.projectId === null ? 'global' : `project ${note.projectId}`}; seen by ${whoSees(note)}`;

const countText = (tokens: number | null): string =>
  tokens === null ? 'not measured yet' : `${tokens}`;

// Title and reading condition: escaped whole, as in a prompt.
const titleText = (note: { title: string }): string => escapePromptText(note.title);
const readWhenText = (note: { readWhen: string }): string => escapePromptText(note.readWhen);
// Body: markdown that holds code, so only the hub's own tags are neutralised.
const bodyText = (note: { body: string }): string => neutralizePromptTags(note.body);

// Who archived the note, when and why, or '' for a live note. The reason is an agent's or the
// cleanup's text, so it is escaped as any note text is.
const archivedText = (note: NoteShown): string =>
  note.archived === null
    ? ''
    : `archived ${note.archived.at.toISOString()} by ${note.archived.by}${note.archived.reason === null ? ', no reason recorded' : `: "${escapePromptText(note.archived.reason)}"`}`;

const noteLine = (note: NoteShown): string =>
  `- Note ${note.id} "${titleText(note)}" (${note.trigger === 'ALWAYS' ? 'always-on' : 'relevance'}; ${placeText(note)}; ${note.ownNote ? 'yours' : "another agent's"}; expires ${note.expiresAt === null ? 'never' : note.expiresAt.toISOString()}; version ${note.version}; last edited by ${note.lastEditedBy}${note.archived === null ? '' : `; ${archivedText(note)}`}; header tokens ${countText(note.headerTokens)}, content tokens ${countText(note.contentTokens)}): ${readWhenText(note)}`;

const detailText = (note: NoteDetail): string =>
  [
    `Note ${note.id}: ${titleText(note)}`,
    readWhenText(note),
    `Where: ${placeText(note)}. Trigger: ${note.trigger === 'ALWAYS' ? 'always-on' : 'relevance'}. Expires: ${note.expiresAt === null ? 'never' : note.expiresAt.toISOString()}. ${note.ownNote ? 'Yours.' : "Another agent's: you cannot change it."}`,
    `Version ${note.version}; last confirmed ${note.lastConfirmedAt.toISOString()}; last edited by ${note.lastEditedBy}.`,
    ...(note.archived === null
      ? []
      : [`Archived: ${archivedText(note).replace(/^archived /, '')}.`]),
    '',
    bodyText(note),
  ].join('\n');

const writtenText = (verb: string, { note, cost, budget }: NoteWritten): string =>
  [
    `${verb} note ${note.id} "${titleText(note)}" (version ${note.version}): ${placeText(note)}; ${note.trigger === 'ALWAYS' ? 'always-on' : 'relevance'}; expires ${note.expiresAt === null ? 'never' : note.expiresAt.toISOString()}.`,
    `Token cost: header ${countText(cost.headerTokens)}, content ${countText(cost.contentTokens)}.`,
    ...(budget === null
      ? []
      : [
          budget.budgetTokens === 0
            ? `Always-on notes now use ${budget.usedTokens} tokens (no budget limit).`
            : `Always-on notes now use ${budget.usedTokens} of ${budget.budgetTokens} tokens.`,
        ]),
  ].join('\n');

type Result = Promise<ToolText>;

export const createNoteTool = (ops: HubOps): ReturnType<typeof tool<typeof createInput>> =>
  tool('create_note', CREATE_NOTE_DESCRIPTION, createInput, async (input): Result => {
    try {
      return toolText(writtenText('Saved', await ops.noteCreate(input)));
    } catch (error) {
      return failure('Note refused', error);
    }
  });

export const updateNoteTool = (ops: HubOps): ReturnType<typeof tool<typeof updateInput>> =>
  tool(
    'update_note',
    UPDATE_NOTE_DESCRIPTION,
    updateInput,
    async ({ noteId: id, ...rest }): Result => {
      try {
        return toolText(writtenText('Updated', await ops.noteUpdate({ id, ...rest })));
      } catch (error) {
        return failure('Update refused', error);
      }
    },
  );

export const deleteNoteTool = (ops: HubOps): ReturnType<typeof tool<typeof deleteInput>> =>
  tool(
    'delete_note',
    DELETE_NOTE_DESCRIPTION,
    deleteInput,
    async ({ noteId: id, reason }): Result => {
      try {
        return toolText(writtenText('Archived', await ops.noteArchive(id, reason)));
      } catch (error) {
        return failure('Archive refused', error);
      }
    },
  );

export const readNoteTool = (ops: HubOps): ReturnType<typeof tool<typeof idInput>> =>
  tool('read_note', READ_NOTE_DESCRIPTION, idInput, async ({ noteId: id }): Result => {
    try {
      return toolText(detailText(await ops.noteRead(id)));
    } catch (error) {
      return failure('Read refused', error);
    }
  });

export const listNotesTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool('list_notes', LIST_NOTES_DESCRIPTION, {}, async (): Result => {
    try {
      const notes = await ops.noteList();
      return toolText(
        notes.length === 0
          ? 'You can see no notes.'
          : ['Notes you can see:', ...notes.map(noteLine)].join('\n'),
      );
    } catch (error) {
      return failure('List refused', error);
    }
  });

export const readArchivedNotesTool = (ops: HubOps): ReturnType<typeof tool<typeof archivedInput>> =>
  tool(
    'read_archived_notes',
    READ_ARCHIVED_NOTES_DESCRIPTION,
    archivedInput,
    async ({ noteId: id }): Result => {
      try {
        const read = await ops.archivedNotesRead(id);
        if (read.kind === 'note') return toolText(detailText(read.note));
        return toolText(
          read.notes.length === 0
            ? 'You have no archived notes here.'
            : ['Your archived notes:', ...read.notes.map(noteLine)].join('\n'),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
  );
