import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  NOTE_ARCHIVE_REASON_MAX,
  NOTE_READ_WHEN_MAX,
  NOTE_READ_WHEN_PREFIX,
  NOTE_TITLE_MAX,
} from '../../../../shared/validation/Note';
import { TEXT_EDIT_CALL_MAX } from '../../../../shared/validation/TextEdit';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import {
  appliesToAnswers,
  howLongTrueAnswers,
  neededByAnswers,
  NOTE_BODY_TOKENS_MAX,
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

const NOTE_MODEL = `A note is something you write down to know again later, kept by the hub. It belongs to you (its owner agent); only you can change or archive it. Four choices decide where it goes:
- **Scope.** A note belongs to one project (this session's current project) or to none (a global note, seen in every project). A note of one project never reaches a session in another. Use one project for what is true of that project alone (its commands, layout, decisions); global for what holds in every project (your own working habits, facts about the owner's setup).
- **Who sees it.** Only you (private), the agents that hold a role you hold (role-shared), or every agent of the owner. Keep a note private when only you would act on it; share it with your role when agents doing the same job would; with every agent only when all of them would.
- **How it reaches you.** An always-on note puts its title and readWhen into every session's prompt, up front, and counts against an always-on token budget; a relevance note stays out of the prompt, and its full text is sent when a model judges, from its title and readWhen alone, that it applies. An always-on note is for what must never be missed; everything else is relevance.
- **Expiry.** A note that is true only until something happens (a freeze, a migration, a deadline) is short-lived and takes an expiry; a lasting note has none. An expired note is gone from every session at that moment and is archived soon after.`;

const STYLE = `Write the body as the next reader needs it: answer first, then only what that reader cannot look up; compressed (short sentences, no filler); structured markdown (a heading or list where it helps scanning, code in fences). State facts that stay true, not a diary of what you did. Keep what does not belong in a note out of it: secrets and credentials, what the project's files or git history already say, and anything only people need.`;

const TOKEN_COST = `Every write answers with the note's token cost: the header tokens (its title and readWhen, what an always-on note costs every session) and the content tokens (the whole note, what reading it costs).`;

export const CREATE_NOTE_DESCRIPTION = `Write a note for yourself and, if you choose, for other agents. Saves the note and answers with its id, where it applies, who sees it, how it reaches readers, and its token cost. Notes are for agents; what people need goes in the project's own files.

${NOTE_MODEL}

You do not pick scope, share or trigger directly: you answer these questions and the hub maps them.
1. neededBy: who needs it? "people" is refused (put it in the project's own files, such as a README or the docs); "agents" goes on.
2. howLongTrue: "lasting", or "short-lived", which needs expiresAt (an ISO time in the future).
3. appliesTo: "this-project" (this session's current project; refused when the session has none) or "any-project" (a global note).
4. whoElseActs: who else would act on it? "only-me" is private; "agents-sharing-my-role" shares it with agents that hold one of your roles; "every-agent" shares it with every agent. If you hold exactly one role, "agents-sharing-my-role" uses it. If you hold several, name one in role. If you hold none, it is refused.
5. readWhen: one line of up to ${NOTE_READ_WHEN_MAX} characters that starts with "${NOTE_READ_WHEN_PREFIX}" and names the situation that calls for the note (such as "${NOTE_READ_WHEN_PREFIX} deploying the API"), not what it says. A reader decides from the title and readWhen alone whether to open the note.
6. mustNeverBeMissed: true makes it an always-on note, false a relevance note.

Limits, each refused by name, with nothing saved: title up to ${NOTE_TITLE_MAX} characters; readWhen as above; body up to ${NOTE_BODY_TOKENS_MAX} tokens, counted by the hub (when counting is unavailable the call fails and says so; try again later); a title that nearly duplicates one of the notes you can see (the same words ignoring case, punctuation and spacing, or at least 80% of the same words) is refused naming that note, so update it instead (update_note); an always-on note that would take your always-on notes over their token budget is refused with the ways out (make it a relevance note, narrow it, update or archive an always-on note, or ask the owner to raise the budget); a budget of 0 means no limit.

${STYLE}

${TOKEN_COST} The call counts tokens, so it can take several seconds. It cannot write a note for another agent, and it cannot change a note later (update_note does).`;

export const UPDATE_NOTE_DESCRIPTION = `Change one of your own notes, from the version you read. Replaces only the fields you give and keeps the rest; answers with the note as saved and its token cost. A note you did not write is refused, even one shared with you. A note you cannot see (another project's, archived or expired) answers that there is no such note.

The version is the one read_note or list_notes showed. If the note changed since, the update is refused naming both versions; read the note again and redo the edit. A successful update counts as confirming the note's text is still true (lastConfirmedAt becomes now); read_note does the same.

Fields (leave one out to keep it): title (up to ${NOTE_TITLE_MAX} characters), readWhen (up to ${NOTE_READ_WHEN_MAX} characters, starting "${NOTE_READ_WHEN_PREFIX}"), body (up to ${NOTE_BODY_TOKENS_MAX} tokens) or edits (see below), mustNeverBeMissed (true always-on, false relevance), expiresAt (an ISO time in the future sets the expiry, null clears it so the note lasts), appliesTo ("this-project" moves it to this session's current project, "any-project" makes it global), whoElseActs ("only-me", "agents-sharing-my-role" with role as in create_note, "every-agent"). To change part of the body, send "edits" with the version instead of the whole body, which is much cheaper: each edit is an exact-text replacement, "oldText" (matched literally, character for character, never as a pattern) replaced by "newText" (an empty string deletes it). Prefer "edits" for a small change and "body" for a rewrite. Give ${TEXT_EDIT_CALL_MAX} edits at most, at least one, applied in order, each to the result of the one before, starting from the body at the version you sent. Unless an edit sets replaceAll to true, its oldText must occur exactly once (add surrounding text to make it unique); with replaceAll true it replaces every occurrence and must occur at least once. An edit that matches nowhere, or more than once without replaceAll, refuses the whole call, naming the edit's position (from 0) and how many times oldText matched, and the note stays as it was. "edits" and "body" in one call are refused; title, readWhen and the other fields go with either. The note after the edits gets every check a new body gets, below. The same limits as create_note apply to what the note becomes, each refused by name with nothing saved: the token limit, a title that nearly duplicates another note you can see (the note itself is not counted), and, for an always-on note, the always-on budget (only the growth over the note's current header is counted).

${NOTE_MODEL}

${STYLE}

${TOKEN_COST} It counts tokens, so it can take several seconds. It cannot archive a note (delete_note does) or change its owner.`;

export const DELETE_NOTE_DESCRIPTION =
  "Archive one of your own notes: it reaches no session from then on, and its text is kept. Nothing is ever deleted: the owner can restore an archived note, and you can read your archived notes only if the owner attached read_archived_notes to you. A note you did not write is refused. A note you cannot see (another project's, archived or expired) answers that there is no such note. Use it when a note is out of date or wrong; use update_note to correct one instead. `reason` is required, 1 to 500 characters: why you archive it. The hub records it with you as the archiver, and the owner reads both beside the note. Answers at once with the note's id and token cost (its header and content tokens, as measured).";

export const READ_NOTE_DESCRIPTION =
  "Read one note whole: its title, readWhen, scope, who sees it, trigger, expiry, version, who last edited it (you, another agent, the owner, or unknown for a note written before the hub recorded it) and body. Reads only the notes you can see (list_notes lists them): your own, those shared with you (by a role you hold, or with every agent), global ones and this session's project's; a note outside that answers that there is no such note, the same as one that does not exist. Reading counts as confirming the note's text is still true (lastConfirmedAt becomes now), so read it when you rely on it, and update_note it when it is wrong. Changes nothing else. Answers at once.";

export const LIST_NOTES_DESCRIPTION =
  "List the notes you can see: your own, those shared with you (by a role you hold, or with every agent), global ones and this session's project's. Not archived or expired ones. Each line gives the note's id, title, readWhen, scope (global or a project), who sees it, trigger (always-on or relevance), expiry, version, who last edited it, whether you own it (only the owner can update_note or delete_note it) and its token costs when measured. The body is not listed: read_note reads one. Takes no input. Answers at once.";

export const READ_ARCHIVED_NOTES_DESCRIPTION =
  "Read your own archived notes: the ones you wrote that were archived, by delete_note, by the owner or by expiry, in this session's project and the global ones. Only the owner attaches this tool; without it a call is refused. With no noteId it lists them (id, title, readWhen, scope, expiry, version, who last edited it, and who archived it, when and why: you, the owner or the hub's expiry pass, with the reason when one was recorded); with a noteId it reads that note whole, with the same. A note that is not yours, not archived, or in another project answers that there is no such note. It changes nothing, restores nothing (the owner restores notes) and does not confirm the note; to bring a note back, write a new one (create_note). Answers at once.";

const noteId = z.number().int().positive();

const createInput = {
  title: z
    .string()
    .describe(
      `The note's title: what it is about, 1 to ${NOTE_TITLE_MAX} characters, one line. It is what readers scan, so make it specific; a title that nearly duplicates a note you can see is refused`,
    ),
  body: z
    .string()
    .describe(
      `The text of the note, markdown, up to ${NOTE_BODY_TOKENS_MAX} tokens: answer first, compressed, structured`,
    ),
  readWhen: z
    .string()
    .describe(
      `One line, up to ${NOTE_READ_WHEN_MAX} characters, starting "${NOTE_READ_WHEN_PREFIX}": the situation that calls for this note, such as "${NOTE_READ_WHEN_PREFIX} deploying the API"`,
    ),
  neededBy: z
    .enum(neededByAnswers)
    .describe('Who needs it: "agents" goes on; "people" is refused, nothing is saved'),
  howLongTrue: z
    .enum(howLongTrueAnswers)
    .describe('"lasting" (no expiry) or "short-lived" (needs expiresAt)'),
  expiresAt: z
    .string()
    .optional()
    .describe(
      'Only for short-lived: when the note stops being true, an ISO time in the future such as 2026-11-02T09:00:00Z. Left out for a lasting note; given with "lasting" it is refused',
    ),
  appliesTo: z
    .enum(appliesToAnswers)
    .describe(
      '"this-project": only sessions in this session\'s current project see it (refused when the session has no project). "any-project": a global note, seen in every project',
    ),
  whoElseActs: z
    .enum(whoElseActsAnswers)
    .describe(
      '"only-me": private to you. "agents-sharing-my-role": agents that hold a role you hold (see role). "every-agent": every agent of the owner',
    ),
  role: z
    .string()
    .optional()
    .describe(
      'Only for "agents-sharing-my-role": the name of one of your roles. Left out, your only role is used; needed when you hold several; given with any other whoElseActs it is refused',
    ),
  mustNeverBeMissed: z
    .boolean()
    .describe(
      "true: always-on (title and readWhen in every session's prompt, counted against the always-on budget). false: relevance (read when a model judges it applies)",
    ),
};

const updateInput = {
  noteId: noteId.describe('The note to change, from list_notes or read_note; it must be yours'),
  version: z
    .number()
    .int()
    .positive()
    .describe('The version you read; an update on an older version is refused'),
  title: z
    .string()
    .optional()
    .describe(`New title, 1 to ${NOTE_TITLE_MAX} characters; left out keeps it`),
  readWhen: z
    .string()
    .optional()
    .describe(
      `New readWhen, up to ${NOTE_READ_WHEN_MAX} characters, starting "${NOTE_READ_WHEN_PREFIX}"; left out keeps it`,
    ),
  body: z
    .string()
    .optional()
    .describe(
      `New body, replaces the whole body, up to ${NOTE_BODY_TOKENS_MAX} tokens; left out keeps it. Use it to rewrite the note; for a small change use edits. Not allowed together with edits`,
    ),
  edits: z
    .array(
      z.object({
        oldText: z
          .string()
          .min(1)
          .describe(
            'The text to replace, matched exactly (no pattern, no whitespace changes). Must occur exactly once in the body unless replaceAll is true',
          ),
        newText: z
          .string()
          .describe('The text to put in its place; an empty string deletes the match'),
        replaceAll: z
          .boolean()
          .optional()
          .describe(
            'true replaces every occurrence of oldText (at least one needed); false or left out needs exactly one occurrence',
          ),
      }),
    )
    .min(1)
    .max(TEXT_EDIT_CALL_MAX)
    .optional()
    .describe(
      `Exact-text replacements of part of the body, 1 to ${TEXT_EDIT_CALL_MAX}, applied in order, each to the result of the one before, starting from the body at the version you sent. Left out: no edits. Not allowed together with body`,
    ),
  expiresAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      'An ISO time in the future sets the expiry; null clears it so the note lasts; left out keeps it',
    ),
  appliesTo: z
    .enum(appliesToAnswers)
    .optional()
    .describe(
      '"this-project" moves the note to this session\'s current project, "any-project" makes it global; left out keeps it',
    ),
  whoElseActs: z
    .enum(whoElseActsAnswers)
    .optional()
    .describe('Who sees it, as in create_note; left out keeps it and its roles'),
  role: z
    .string()
    .optional()
    .describe(
      'With "agents-sharing-my-role": the name of one of your roles, needed when you hold several; with any other whoElseActs, refused',
    ),
  mustNeverBeMissed: z
    .boolean()
    .optional()
    .describe('true makes it always-on, false relevance; left out keeps it'),
};

const idInput = { noteId: noteId.describe('The note, from list_notes') };

const deleteInput = {
  noteId: noteId.describe('The note to archive, from list_notes; it must be yours'),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(NOTE_ARCHIVE_REASON_MAX)
    .describe(
      `Why you archive it, 1 to ${NOTE_ARCHIVE_REASON_MAX} characters. Required. The owner reads it beside the archived note`,
    ),
};

const archivedInput = {
  noteId: noteId
    .optional()
    .describe('An archived note of yours to read whole. Left out, lists them'),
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
