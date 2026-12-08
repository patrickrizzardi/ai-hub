/*
 * The note tools' shared text (tool picker category notes: create_note, update_note, delete_note,
 * read_note, list_notes, read_archived_notes and propose_notes_cleanup), said once here and not in
 * each tool's description (tools/notes.ts, tools/notesCleanup.ts). Every section's `tools` list
 * says which tools its sentences are true of, and keys the section (toolBlocks.ts). A tool keeps
 * the limits that are its own.
 */
import {
  NOTE_READ_WHEN_MAX,
  NOTE_READ_WHEN_PREFIX,
  NOTE_TITLE_MAX,
} from '../../../../shared/validation/Note';
import { NOTE_BODY_TOKENS_MAX } from '../tools/noteAnswers';
import type { ToolBlock } from './toolBlocks';

// The paragraphs read "Each of <tools>: ..." in the prompt, so each begins as a sentence about one tool.
// "Owner" is the human owner everywhere in the note tools' text; the agent that wrote a note is its author.
const NOTE_MODEL = `It handles notes: knowledge an agent writes down to know again later, kept by the hub. A note belongs to the agent that wrote it, its author. A note has four properties:
- Scope: one project, or none (a global note, seen in every project).
- Audience: private (only its author), role-shared (agents holding a role its author holds) or every agent.
- Trigger: always-on puts the note's title and readWhen into every session's prompt and counts against an always-on token budget; relevance keeps the note out of the prompt, and its full text is sent when a model judges, from title and readWhen alone, that it applies.
- Expiry: a short-lived note takes an expiry; an expired note is gone from every session at once and archived soon after. A lasting note has none.`;

const VISIBLE = `It works only on notes you can see: your own, those shared with you (by a role you hold, or with every agent), global ones and this session's project's, never archived or expired ones.`;

const NO_SUCH_NOTE = `A note outside that is refused in the same words whether or not it exists.`;

const OWN_ONLY = `A note you did not write is refused, even one shared with you.`;

const CLEANUP_SESSION = `It is refused in a notes cleanup session, where propose_notes_cleanup is the way to change notes.`;

const WRITING = `Limits, each refused by name with nothing saved: title one line, up to ${NOTE_TITLE_MAX} characters; body up to ${NOTE_BODY_TOKENS_MAX} tokens, counted by the hub (when counting is unavailable the call fails and says so: try again later); readWhen one line, up to ${NOTE_READ_WHEN_MAX} characters, starting "${NOTE_READ_WHEN_PREFIX}" and naming the situation that calls for the note (such as "${NOTE_READ_WHEN_PREFIX} deploying the API"), not what it says.
Where a note goes is set by these answers:
- appliesTo: "this-project" is this session's current project (refused when the session has none); "any-project" is a global note.
- whoElseActs: "only-me" is private; "agents-sharing-my-role" is agents holding a role you hold; "every-agent" is every agent. With one role held it is used; with several, name one in role; with none it is refused. role goes only with "agents-sharing-my-role" and is refused otherwise.
- mustNeverBeMissed: true is always-on, false is relevance.`;

const COUNTED = `A title that nearly duplicates one of the notes you can see (the same words ignoring case, punctuation and spacing, or at least 80% of the same words) is refused naming that note: update it instead if it is yours. An always-on note that would take your always-on notes over their token budget is refused. Counting a note's tokens (a new note, or an update that changes its text) can take several seconds. The answer gives the token cost: header tokens (title and readWhen, what an always-on note costs every session) and content tokens (the whole note, what reading it costs), and for an always-on note your always-on use against the budget.`;

const CONFIRMS = `A successful call counts as confirming the note's text is still true (its last-confirmed time becomes now).`;

const SHOWN = `It shows each note's id, title, readWhen, where it applies and who sees it, trigger, expiry, version, and who last edited it.`;

export const noteBlock: ToolBlock = {
  id: 'noteTools',
  version: 1,
  sections: [
    // what a note is, for every tool that writes, reads or proposes one
    {
      tools: [
        'create_note',
        'update_note',
        'delete_note',
        'read_note',
        'list_notes',
        'read_archived_notes',
        'propose_notes_cleanup',
      ],
      text: NOTE_MODEL,
    },
    // the tools bounded by the agent's audience
    {
      tools: ['read_note', 'list_notes', 'update_note', 'delete_note', 'propose_notes_cleanup'],
      text: VISIBLE,
    },
    // those of them that take a note's id or ids
    {
      tools: ['read_note', 'update_note', 'delete_note', 'propose_notes_cleanup'],
      text: NO_SUCH_NOTE,
    },
    // the tools that change or archive one note
    { tools: ['update_note', 'delete_note'], text: OWN_ONLY },
    // the tools that write a note, refused where only a proposal may
    { tools: ['create_note', 'update_note', 'delete_note'], text: CLEANUP_SESSION },
    // the tools that take a note's text and answers
    { tools: ['create_note', 'update_note', 'propose_notes_cleanup'], text: WRITING },
    // the tools that write a note under the budget
    { tools: ['create_note', 'update_note'], text: COUNTED },
    // the tools that confirm a note
    { tools: ['read_note', 'update_note'], text: CONFIRMS },
    // the tools that show a note's properties
    { tools: ['read_note', 'list_notes', 'read_archived_notes'], text: SHOWN },
  ],
};
