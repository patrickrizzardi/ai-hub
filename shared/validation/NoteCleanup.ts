import * as v from 'valibot';
import { IdListSchema, IdSchema } from './IdList';
import { NoteReadWhenSchema, NoteShareSchema, NoteTitleSchema, NoteTriggerSchema } from './Note';

/*
 * A notes cleanup (plan #14, card #239): the owner starts a session of an over-budget agent, which
 * proposes which notes to archive, merge or narrow; the owner approves or rejects the whole
 * proposal in the Inbox. The rules are in server/modules/notes/cleanups.ts.
 *
 * Changes (`NoteCleanupChange`, `kind` says which):
 *  - 'archive': the note is archived.
 *  - 'merge': one new note with the given text is written under the cleanup agent, and every note in
 *    `noteIds` is archived. The new note has the trigger, share, roles and project given here.
 *  - 'narrow': the note keeps its text and owner and reaches fewer sessions. Only the fields present
 *    change: `trigger` 'RELEVANCE' (always-on to relevance), `share` ('role' with `roleIds`, or
 *    'none': a smaller audience) and `projectId` (a global note, or a note of several projects, to one
 *    project: the session's).
 * Every touched note is one the agent's sessions load: its own, shared with its role, or shared with
 * every agent, global or of the session's project. A note is touched by at most one change.
 *
 * Nothing changes until approval. Approval applies every change in one transaction and is refused
 * (409, status 'refused', nothing changed) when any touched note's `version` is not the one the
 * proposal recorded, or the note is gone: `staleNoteIds` names them.
 *
 * Statuses: 'started' (the session runs, no proposal yet; never listed), 'open' (a proposal waits
 * on the owner), 'approved', 'rejected', 'refused' (an approval found a note changed). A started or
 * open cleanup is the agent's and project's one running cleanup: starting another returns its
 * session.
 */

export const noteCleanupStatuses = ['started', 'open', 'approved', 'rejected', 'refused'] as const;
export type NoteCleanupStatus = (typeof noteCleanupStatuses)[number];

export const NOTE_CLEANUP_REASON_MAX = 500;
export const NOTE_CLEANUP_SUMMARY_MAX = 800;
export const NOTE_CLEANUP_CHANGES_MAX = 40;

export const NoteCleanupReasonSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(NOTE_CLEANUP_REASON_MAX),
);

const ArchiveChangeSchema = v.object({
  kind: v.literal('archive'),
  noteId: v.number(),
  reason: NoteCleanupReasonSchema,
});

const MergeChangeSchema = v.object({
  kind: v.literal('merge'),
  // the notes archived by the merge, two or more
  noteIds: v.pipe(IdListSchema, v.minLength(2)),
  title: NoteTitleSchema,
  readWhen: NoteReadWhenSchema,
  body: v.string(),
  trigger: NoteTriggerSchema,
  share: NoteShareSchema,
  roleIds: v.array(v.number()),
  // null: a global note
  projectId: v.nullable(v.number()),
  reason: NoteCleanupReasonSchema,
  // measured when the proposal was made, stored on the new note at approval; null when unmeasured
  headerTokens: v.nullable(v.number()),
  contentTokens: v.nullable(v.number()),
  // set at approval: the note the merge wrote
  createdNoteId: v.optional(v.number()),
});

const NarrowChangeSchema = v.object({
  kind: v.literal('narrow'),
  noteId: v.number(),
  trigger: v.optional(v.literal('RELEVANCE')),
  share: v.optional(v.picklist(['none', 'role'])),
  roleIds: v.optional(v.array(v.number())),
  projectId: v.optional(v.number()),
  reason: NoteCleanupReasonSchema,
});

export const NoteCleanupChangeSchema = v.variant('kind', [
  ArchiveChangeSchema,
  MergeChangeSchema,
  NarrowChangeSchema,
]);

export type NoteCleanupChange = v.InferOutput<typeof NoteCleanupChangeSchema>;
export type NoteCleanupMerge = v.InferOutput<typeof MergeChangeSchema>;
export type NoteCleanupNarrow = v.InferOutput<typeof NarrowChangeSchema>;

// A touched note as it is now, for the Inbox item to list by name. `current` is false for a note
// that no longer exists (then only `id` is meaningful: the other fields are empty).
export const NoteCleanupNoteSchema = v.object({
  id: v.number(),
  agentId: v.number(),
  // empty: a global note
  projectIds: v.array(v.number()),
  title: v.string(),
  readWhen: v.string(),
  trigger: NoteTriggerSchema,
  share: NoteShareSchema,
  roleIds: v.array(v.number()),
  version: v.number(),
  archivedAt: v.nullable(v.date()),
  headerTokens: v.nullable(v.number()),
  exists: v.boolean(),
});

export type NoteCleanupNote = v.InferOutput<typeof NoteCleanupNoteSchema>;

/*
 * A cleanup as the API returns it: the list entry and the detail are the same shape.
 *  - changes        in the order the agent listed them
 *  - notes          every touched note as it is now (a deleted one with exists false), by id
 *  - versions       note id (as text) to the version recorded at proposal time
 *  - staleNoteIds   touched notes whose version is not the recorded one now, or that are gone; an
 *                   approval would be refused while this is not empty (always empty once decided)
 *  - budget         the agent's always-on use before and after the changes, and its budget, in
 *                   tokens; null while status is 'started'
 *  - refusal        for 'refused': the sentence naming the changed notes
 */
export const NoteCleanupViewSchema = v.object({
  id: v.number(),
  agentId: v.number(),
  // null: a session with no project
  projectId: v.nullable(v.number()),
  sessionId: v.string(),
  status: v.picklist(noteCleanupStatuses),
  summary: v.nullable(v.string()),
  changes: v.array(NoteCleanupChangeSchema),
  notes: v.array(NoteCleanupNoteSchema),
  versions: v.record(v.string(), v.number()),
  staleNoteIds: v.array(v.number()),
  budget: v.nullable(v.object({ tokens: v.number(), before: v.number(), after: v.number() })),
  refusal: v.nullable(v.string()),
  proposedAt: v.nullable(v.date()),
  decidedAt: v.nullable(v.date()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type NoteCleanupView = v.InferOutput<typeof NoteCleanupViewSchema>;

// POST /api/v1/note-cleanups/start: the agent and project whose notes to clean up. `projectId` null
// is a session with no project (its notes are the global ones).
export const NoteCleanupStartSchema = v.strictObject({
  agentId: IdSchema,
  projectId: v.nullable(IdSchema),
});

export type NoteCleanupStart = v.InferOutput<typeof NoteCleanupStartSchema>;

// The answer: the cleanup session to open, the cleanup, and whether it was already running.
export const NoteCleanupStartedSchema = v.object({
  sessionId: v.string(),
  cleanupId: v.number(),
  alreadyRunning: v.boolean(),
});

export type NoteCleanupStarted = v.InferOutput<typeof NoteCleanupStartedSchema>;

// GET /api/v1/note-cleanups query: 'open' (default) the proposals waiting on the owner, 'decided'
// the approved, rejected and refused ones, 'all' both. A cleanup still 'started' is never listed.
export const noteCleanupListStates = ['open', 'decided', 'all'] as const;

export const NoteCleanupListQuerySchema = v.strictObject({
  status: v.optional(v.picklist(noteCleanupListStates), 'open'),
});

export type NoteCleanupListQuery = v.InferOutput<typeof NoteCleanupListQuerySchema>;

/*
 * POST /api/v1/note-cleanups/:id/approve: the `proposedAt` of the proposal the owner read. The agent
 * may replace an open proposal in place (same id), so an approval names the one it means: one whose
 * `proposedAt` is not the proposal's now is refused (409, `current` the proposal as it is, still
 * open) and nothing changes.
 */
export const NoteCleanupApproveSchema = v.strictObject({
  proposedAt: v.pipe(
    v.string(),
    v.isoTimestamp('The proposal’s proposedAt, as the hub sent it'),
    v.transform((text) => new Date(text)),
  ),
});

export type NoteCleanupApprove = v.InferOutput<typeof NoteCleanupApproveSchema>;
