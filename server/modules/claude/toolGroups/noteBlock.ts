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
const NOTE_MODEL = `It handles notes: knowledge an agent writes down to know again later, kept by the hub. A note belongs to the agent that wrote it, its owner. A note has four properties:
- Scope: one project, or none (a global note, seen in every project). A note of one project never reaches a session in another.
- Audience: private (only the owner), role-shared (agents holding a role the owner holds) or every agent.
- Trigger: always-on puts the note's title and readWhen into every session's prompt and counts against an always-on token budget; relevance keeps the note out of the prompt, and its full text is sent when a model judges, from title and readWhen alone, that it applies.
- Expiry: a short-lived note takes an expiry, and an expired note is gone from every session at once and archived soon after. A lasting note has none.`;

const VISIBLE = `It works only on notes you can see: your own, those shared with you (by a role you hold, or with every agent), global ones and this session's project's, never archived or expired ones. A note outside that is refused in the same words whether or not it exists.`;

const OWN_ONLY = `A note you did not write is refused, even one shared with you.`;

const CLEANUP_SESSION = `It is refused in a notes cleanup session, where propose_notes_cleanup is the way to change notes.`;

const WRITING = `Limits, each refused by name with nothing saved: title up to ${NOTE_TITLE_MAX} characters; body up to ${NOTE_BODY_TOKENS_MAX} tokens, counted by the hub (when counting is unavailable the call fails and says so: try again later); readWhen up to ${NOTE_READ_WHEN_MAX} characters, one line starting "${NOTE_READ_WHEN_PREFIX}" that names the situation that calls for the note (such as "${NOTE_READ_WHEN_PREFIX} deploying the API"), not what it says. A reader decides from title and readWhen alone whether to open the note.
Where a note goes is set by these answers:
- appliesTo: "this-project" is this session's current project (refused when the session has none); "any-project" is a global note.
- whoElseActs: "only-me" is private; "agents-sharing-my-role" is agents holding a role you hold; "every-agent" is every agent. With one role held it is used; with several, name one in role; with none it is refused. role goes only with "agents-sharing-my-role" and is refused otherwise.
- mustNeverBeMissed: true is always-on, false is relevance.
Choose narrowly: one project for what is true of that project alone, global for what holds in every project; private when only you would act on it, your role when agents doing the same job would, every agent only when all would; always-on only for what must never be missed.
Write the body as the next reader needs it: answer first, then only what that reader cannot look up; compressed (short sentences, no filler); structured markdown (a heading or list where it helps scanning, code in fences). State facts that stay true, not a diary of what you did. Keep out secrets and credentials, what the project's files or git history already say, and anything only people need.`;

const COUNTED = `A title that nearly duplicates one of your other visible notes (the same words ignoring case, punctuation and spacing, or at least 80% of the same words) is refused naming that note: update it instead if it is yours. An always-on note that would take your always-on notes over their token budget is refused with the ways out (make it a relevance note, narrow it, update or archive an always-on note, or ask the owner to raise the budget); a budget of 0 means no limit. Counting a note's tokens (a new note, or an update that changes its text) can take several seconds. The answer gives the token cost: header tokens (title and readWhen, what an always-on note costs every session) and content tokens (the whole note, what reading it costs), and for an always-on note your always-on use against the budget.`;

const CONFIRMS = `A successful call counts as confirming the note's text is still true (its last-confirmed time becomes now).`;

const SHOWN = `It shows each note's id, title, readWhen, where it applies and who sees it, trigger, expiry, version, and who last edited it (you, the owner, another agent, or unknown for a note written before the hub recorded it).`;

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
