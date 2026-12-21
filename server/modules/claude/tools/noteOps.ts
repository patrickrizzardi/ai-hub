import type { NoteShare, NoteTrigger } from '../../../../shared/validation/Note';
import type { TextEdit } from '../../../../shared/validation/TextEdit';
import type { ProposedChange } from '../../notes/cleanupChanges';
import type { AppliesTo, HowLongTrue, NeededBy, WhoElseActs } from './noteAnswers';

/*
 * The ops behind the note tools (notes.ts; sessions/hubNotes.ts), part of HubOps (contract.ts).
 * Each is bound to the calling session: the user, the agent and the project come from the session's
 * own record, never from the tool's input, and every read is bounded by the agent's audience
 * (modules/notes/audience.ts). A refusal is a HubToolError the agent reads.
 */

// A note as the agent reads it. `ownNote` is true when the caller wrote it, so it may change it.
export interface NoteShown {
  id: number;
  title: string;
  readWhen: string;
  // the projects the note applies to, ascending; empty for a global note
  projectIds: Array<number>;
  share: NoteShare;
  // the names of the roles a 'role' note is shared with
  roleNames: Array<string>;
  trigger: NoteTrigger;
  expiresAt: Date | null;
  lastConfirmedAt: Date;
  version: number;
  ownNote: boolean;
  // who wrote the note last, in words for the caller: 'the owner', 'you', 'agent 7', 'a deleted
  // agent', or 'unknown' for a note written before the hub recorded it
  lastEditedBy: string;
  // set on an archived note: when, by whom in the same words plus 'the hub' (the expiry pass), and
  // the reason; null reason when the owner archived it from the Notes page or the archive is from
  // before the hub recorded one
  archived: { at: Date; by: string; reason: string | null } | null;
  // null until the hub has measured the note
  headerTokens: number | null;
  contentTokens: number | null;
}

export interface NoteDetail extends NoteShown {
  body: string;
}

// What a write costs the note's readers, measured at the write (never null).
export interface NoteCost {
  headerTokens: number;
  contentTokens: number;
}

// The always-on budget after the write, for an always-on note; null for a relevance note.
export interface NoteBudgetAfter {
  usedTokens: number;
  budgetTokens: number;
}

export interface NoteWritten {
  note: NoteShown;
  // measured at a create or update, so never null there; an archive shows the stored counts, null
  // for a note the hub has not measured yet
  cost: { [Count in keyof NoteCost]: number | null };
  budget: NoteBudgetAfter | null;
}

// create_note's input: the note's text and the answers to its guiding questions.
export interface NoteCreateInput {
  title: string;
  body: string;
  readWhen: string;
  neededBy: NeededBy;
  howLongTrue: HowLongTrue;
  expiresAt?: string | undefined;
  appliesTo: AppliesTo;
  // the projects of appliesTo "these-projects"; left out with the other answers
  projectIds?: Array<number> | undefined;
  whoElseActs: WhoElseActs;
  role?: string | undefined;
  mustNeverBeMissed: boolean;
}

// update_note's input: the version read, and the fields to change; a field left out keeps its value.
export interface NoteUpdateInput {
  id: number;
  version: number;
  title?: string | undefined;
  readWhen?: string | undefined;
  body?: string | undefined;
  // exact-text replacements of the stored body; never together with `body`
  edits?:
    ReadonlyArray<Omit<TextEdit, 'replaceAll'> & { replaceAll?: boolean | undefined }> | undefined;
  // a time sets the expiry, null clears it
  expiresAt?: string | null | undefined;
  appliesTo?: AppliesTo | undefined;
  projectIds?: Array<number> | undefined;
  whoElseActs?: WhoElseActs | undefined;
  role?: string | undefined;
  mustNeverBeMissed?: boolean | undefined;
}

export interface NoteOps {
  noteCreate: (input: NoteCreateInput) => Promise<NoteWritten>;
  noteUpdate: (input: NoteUpdateInput) => Promise<NoteWritten>;
  // archives one of the caller's own notes, recording the reason (1 to 500 characters); it is never
  // deleted
  noteArchive: (id: number, reason: string) => Promise<NoteWritten>;
  // one note of the caller's audience, whole; confirms it
  noteRead: (id: number) => Promise<NoteDetail>;
  // the caller's audience
  noteList: () => Promise<Array<NoteShown>>;
  // the caller's own archived notes of its project and the global ones: one whole when an id is
  // given, else the list
  archivedNotesRead: (
    id: number | undefined,
  ) => Promise<{ kind: 'note'; note: NoteDetail } | { kind: 'list'; notes: Array<NoteShown> }>;
}

// propose_notes_cleanup's result: what was stored, and the agent's always-on use before and after.
export interface NotesCleanupProposed {
  cleanupId: number;
  changeCount: number;
  // distinct notes the changes touch
  noteCount: number;
  budget: { tokens: number; before: number; after: number };
}

/*
 * The op behind propose_notes_cleanup (notesCleanup.ts; sessions/hubNoteCleanup.ts), part of HubOps.
 * Bound to the calling session like the note ops: only a notes cleanup session may call it, and it
 * writes the proposal and no note.
 */
export interface NoteCleanupOps {
  notesCleanupPropose: (input: {
    summary?: string | undefined;
    changes: Array<ProposedChange>;
  }) => Promise<NotesCleanupProposed>;
}
