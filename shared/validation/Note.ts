import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { IdListSchema, IdSchema } from './IdList';
import { LibraryContentSchema, LibraryNameSchema, singleLine } from './LibraryItem';
import { queryNumber } from './queryNumber';
import { TextEditListSchema } from './TextEdit';

/*
 * A note: what an agent wrote down to know again later, kept by the hub (server/modules/notes/).
 * An agent owns each note (`agentId`). `share` says who else sees it: 'none' (the owner only), 'role'
 * (agents that hold one of `roleIds`) or 'all' (every agent of the user). `projectIds` is the set of
 * projects the note applies to: empty is a global note, seen in every project and in a session with
 * no project; otherwise the note is seen only in sessions of one of those projects, and never in a
 * session with no project.
 * `trigger` says how it reaches the agent: ALWAYS puts its header (title and readWhen) in the
 * prompt up front and counts against the always-on budget; RELEVANCE sends the full text when a
 * model judges it applies, from its title and readWhen alone. `readWhen` is that judgement's
 * input: it says WHEN to read the note (and starts with "Read when"), not what it says.
 *
 * A note is archived by the owner, or by the hub once `expiresAt` has passed, and an archived or
 * expired note reaches no session. `version` starts at 1 and rises with every write; an update
 * names the version it was made from, and one that is out of date is refused with a 409.
 */

export const noteTriggers = ['ALWAYS', 'RELEVANCE'] as const;
export type NoteTrigger = (typeof noteTriggers)[number];

export const noteShares = ['none', 'role', 'all'] as const;
export type NoteShare = (typeof noteShares)[number];

// Who wrote a note last, and who archived it: the owner (the Notes page), an agent (its note tools),
// or the hub itself (the expiry pass archives; it never edits).
export const noteEditorKinds = ['owner', 'agent'] as const;
export type NoteEditorKind = (typeof noteEditorKinds)[number];
export const noteArchiverKinds = ['owner', 'agent', 'hub'] as const;
export type NoteArchiverKind = (typeof noteArchiverKinds)[number];

// Hard limits shared by the owner's Notes page and the agent's note tools.
export const NOTE_TITLE_MAX = 80;
export const NOTE_READ_WHEN_MAX = 300;
export const NOTE_READ_WHEN_PREFIX = 'Read when';

// The binding limit on a body is 10,000 tokens, which the create_note tool enforces (plan #14,
// card #237) because only a measurement can. This character cap is a storage bound clearly above
// that (10,000 tokens is at most about 40,000 characters of English), so it never refuses a body
// the token limit allows.
export const NOTE_BODY_MAX = 60_000;

// The reason delete_note requires, 1 to 500 characters.
export const NOTE_ARCHIVE_REASON_MAX = 500;

export const NoteTitleSchema = v.pipe(LibraryNameSchema, v.maxLength(NOTE_TITLE_MAX));

// One line, 1 to 300 characters, starting with 'Read when': the situation that tells the pick
// when to read the note, not what the note says.
export const NoteReadWhenSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(NOTE_READ_WHEN_MAX),
  singleLine,
  v.startsWith(
    NOTE_READ_WHEN_PREFIX,
    `Must start with "${NOTE_READ_WHEN_PREFIX}" and name the situation that calls for the note, such as "${NOTE_READ_WHEN_PREFIX} deploying the API"`,
  ),
);

export const NoteBodySchema = v.pipe(LibraryContentSchema, v.maxLength(NOTE_BODY_MAX));

export const NoteShareSchema = v.picklist(noteShares);
export const NoteTriggerSchema = v.picklist(noteTriggers);

// An ISO time on the wire, a Date once parsed. Year 0000 passes the ISO check but Postgres has no
// year 0, so it is refused here as a 400 instead of failing the write as a 500.
const NOTE_EXPIRES_AT_EXAMPLE = 'An ISO time, such as 2026-11-02T09:00:00Z';
// The ISO check lets day 31 through in any month, and the runtime's Date rolls a day that does not
// exist into the next month (2027-02-29 becomes 03-01), so an expiry would be stored on a day the
// owner never wrote. The calendar day is checked on the text, in its own zone, before parsing.
const daysInMonthOf = (year: number, month: number): number => {
  if (month === 2) {
    const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return isLeapYear ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

const dayExists = (text: string): boolean =>
  Number(text.slice(8, 10)) <= daysInMonthOf(Number(text.slice(0, 4)), Number(text.slice(5, 7)));

const NoteExpiresAtSchema = v.nullable(
  v.pipe(
    v.string(),
    v.isoTimestamp(NOTE_EXPIRES_AT_EXAMPLE),
    v.check(dayExists, NOTE_EXPIRES_AT_EXAMPLE),
    v.transform((text) => new Date(text)),
    v.check((date) => date.getUTCFullYear() >= 1, NOTE_EXPIRES_AT_EXAMPLE),
  ),
);

export const NoteSchema = v.object({
  id: v.number(),
  userId: v.number(),
  agentId: v.number(),
  title: v.string(),
  readWhen: v.string(),
  body: v.string(),
  share: NoteShareSchema,
  trigger: NoteTriggerSchema,
  expiresAt: v.nullable(v.date()),
  // when the text was last written or confirmed
  lastConfirmedAt: v.date(),
  // set when the note is archived, by its owner or by the expiry pass; null for a live note
  archivedAt: v.nullable(v.date()),
  // who wrote the note last (create, edit, archive or restore; never the hub's expiry pass), and for
  // an agent which one (null for the owner, or an agent deleted since). Both null on a note written
  // before migration 139, whose editor was not recorded.
  lastEditedByKind: v.nullable(v.picklist(noteEditorKinds)),
  lastEditedByAgentId: v.nullable(v.number()),
  // who archived the note and why; all null on a live note, and the three of a note archived before
  // migration 139 too. The owner's archive from the Notes page has no reason: kind 'owner', reason
  // null. An agent's archive (delete_note) always has one, and the expiry pass's kind is 'hub'.
  archivedByKind: v.nullable(v.picklist(noteArchiverKinds)),
  archivedByAgentId: v.nullable(v.number()),
  archiveReason: v.nullable(v.string()),
  version: v.number(),
  // tokens of the header (title and readWhen) and of the full text; null until measured, and again
  // after the text changes (migration 97)
  headerTokens: v.nullable(v.number()),
  contentTokens: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// A note as the API returns it: the row, the ids of the roles it is shared with (empty unless
// `share` is 'role') and the ids of the projects it applies to (empty for a global note), each
// ascending.
export const NoteViewSchema = v.object({
  ...NoteSchema.entries,
  roleIds: v.array(v.number()),
  projectIds: v.array(v.number()),
});

export type NoteAttributes = v.InferOutput<typeof NoteSchema>;
export type NoteView = v.InferOutput<typeof NoteViewSchema>;

export type NoteCreationAttributes = Optional<
  NoteAttributes,
  | 'id'
  | 'share'
  | 'expiresAt'
  | 'lastConfirmedAt'
  | 'archivedAt'
  | 'lastEditedByKind'
  | 'lastEditedByAgentId'
  | 'archivedByKind'
  | 'archivedByAgentId'
  | 'archiveReason'
  | 'version'
  | 'headerTokens'
  | 'contentTokens'
  | 'createdAt'
  | 'updatedAt'
>;

/*
 * The roles and the share go together: a 'role' note names at least one role, and any other share
 * names none, so a role list that would do nothing is refused instead of stored.
 */
const rolesMatchShare = (note: { share: NoteShare; roleIds: ReadonlyArray<number> }): boolean => {
  const namesRoles = note.roleIds.length > 0;
  return note.share === 'role' ? namesRoles : !namesRoles;
};

const ROLES_MATCH_SHARE =
  "A 'role' note names at least one role, and a note shared any other way names none";

const noteFields = {
  title: NoteTitleSchema,
  readWhen: NoteReadWhenSchema,
  body: NoteBodySchema,
  trigger: NoteTriggerSchema,
  share: v.optional(NoteShareSchema, 'none'),
  roleIds: v.optional(IdListSchema, []),
};

// The projects a note applies to; the module checks they are the user's own.
const NoteProjectIdsSchema = IdListSchema;

// POST /api/v1/notes: the owner makes a note for one of their agents. Left out, a note is global
// ('projectIds' empty), never expires ('expiresAt') and is private to its agent ('share').
export const NoteInputSchema = v.pipe(
  v.strictObject({
    ...noteFields,
    agentId: IdSchema,
    projectIds: v.optional(NoteProjectIdsSchema, []),
    expiresAt: v.optional(NoteExpiresAtSchema, null),
  }),
  v.forward(
    v.check((note) => rolesMatchShare(note), ROLES_MATCH_SHARE),
    ['roleIds'],
  ),
);

// PUT /api/v1/notes/:id: replaces the note's text, share, trigger and roles, from the version the
// client read. A `projectIds` left out keeps the note's projects (an empty list makes it global), and an
// `expiresAt` left out keeps its expiry (null clears it). The owner agent never changes.
export const NoteUpdateSchema = v.pipe(
  v.strictObject({
    ...noteFields,
    version: IdSchema,
    projectIds: v.optional(NoteProjectIdsSchema),
    expiresAt: v.optional(NoteExpiresAtSchema),
  }),
  v.forward(
    v.check((note) => rolesMatchShare(note), ROLES_MATCH_SHARE),
    ['roleIds'],
  ),
);

// update_note `edits`: exact-text replacements of the note's body (shared/validation/TextEdit.ts),
// applied in order to the body at the version the caller sent. The result is held to the same
// checks as a whole `body` (the token limit, NoteBodySchema).
export const NoteEditListSchema = TextEditListSchema;

// An archive's reason: 1 to 500 characters once trimmed. An agent's archive requires one; the owner's
// archive from the Notes page has none.
export const NoteArchiveReasonSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'A reason is required'),
  v.maxLength(NOTE_ARCHIVE_REASON_MAX, `At most ${NOTE_ARCHIVE_REASON_MAX} characters`),
);

/*
 * Who makes a note write, as the notes module takes it (server/modules/notes/notes.ts): the owner, or
 * the agent whose tool wrote it. Every note write names one, so no write can leave the editor
 * unrecorded.
 */
export type NoteEditor = { kind: 'owner' } | { kind: 'agent'; agentId: number };

export type NoteInput = v.InferOutput<typeof NoteInputSchema>;
export type NoteUpdate = v.InferOutput<typeof NoteUpdateSchema>;

/*
 * GET /api/v1/notes query: `agentId` lists one agent's notes, `projectId` the notes of one project
 * (an id; a note of several projects is listed under each) or the global ones ('none'), `state` the live notes (default), the archived ones or both. An archived
 * note is the owner's to restore; a live one whose expiry has passed is listed until the hub's
 * next expiry pass archives it.
 */
export const noteStates = ['active', 'archived', 'all'] as const;
export type NoteState = (typeof noteStates)[number];

const QueryIdSchema = v.pipe(
  v.string(),
  v.regex(/^[1-9]\d*$/, 'Must be a positive whole number'),
  v.transform(Number),
  v.safeInteger('Must be a positive whole number'),
);

export const NOTE_PAGE_DEFAULT = 50;
export const NOTE_PAGE_MAX = 200;

/*
 * GET /api/v1/notes: newest note first (highest id), a page at a time, as the secrets log pages
 * (Secret.ts SecretEventQuerySchema): `limit` notes (default 50, at most 200) with an id below
 * `before`, narrowed by `agentId`, `projectId` (an id: the notes whose projects include it; or 'none' for the global notes) and `state`
 * (active, the default, archived or all). The answer is a NotePage: `nextBefore` is the id to send
 * as `before` for the next page, null on the last. A caller that wants every note follows it.
 */
export const NoteListQuerySchema = v.strictObject({
  before: v.optional(queryNumber('before', 1, Number.MAX_SAFE_INTEGER)),
  limit: v.optional(queryNumber('limit', 1, NOTE_PAGE_MAX), String(NOTE_PAGE_DEFAULT)),
  agentId: v.optional(QueryIdSchema),
  projectId: v.optional(
    v.union([
      v.pipe(
        v.literal('none'),
        v.transform((): null => null),
      ),
      QueryIdSchema,
    ]),
  ),
  state: v.optional(v.picklist(noteStates), 'active'),
});

export type NoteListQuery = v.InferOutput<typeof NoteListQuerySchema>;

export interface NotePage {
  notes: Array<NoteView>;
  nextBefore: number | null;
}

/*
 * GET /api/v1/notes/budget query: one agent's session in one project (`projectId` an id, or 'none'
 * for a session with no project); both required, since the always-on budget is per agent and per
 * project.
 */
export const NoteBudgetQuerySchema = v.strictObject({
  agentId: QueryIdSchema,
  projectId: v.union([
    v.pipe(
      v.literal('none'),
      v.transform((): null => null),
    ),
    QueryIdSchema,
  ]),
});

export type NoteBudgetQuery = v.InferOutput<typeof NoteBudgetQuerySchema>;

/*
 * What an agent's always-on notes cost in one project, as GET /api/v1/notes/budget answers.
 *  - budgetTokens   the budget in force: the project's own when it has one (source 'project'),
 *                   else the hub-wide per-agent budget (HubSettings.ts noteBudgetTokens)
 *  - usedTokens     the summed header tokens (title and readWhen) of every always-on note that
 *                   session loads: the agent's own, those shared by role, those shared with every
 *                   agent; global ones plus that project's
 *  - unmeasuredNotes how many of those notes have no header count yet and so add nothing to
 *                   usedTokens until the count worker measures them (usedTokens is then a floor)
 */
export const NoteBudgetUseSchema = v.object({
  budgetTokens: v.number(),
  budgetSource: v.picklist(['project', 'hub']),
  usedTokens: v.number(),
  unmeasuredNotes: v.number(),
  alwaysOnNotes: v.number(),
});

export type NoteBudgetUse = v.InferOutput<typeof NoteBudgetUseSchema>;

/*
 * GET /api/v1/notes/budget/overview: the budget use of every agent of the caller in every session
 * scope the Notes page shows: each of the caller's projects, and `projectId` null for a session
 * with no project. One row per (agent, project) pair, each exactly what GET /notes/budget answers
 * for that pair, so the Budget tab, its banner and its "over" count read one call, not one per pair.
 */
export const NoteBudgetOverviewRowSchema = v.object({
  ...NoteBudgetUseSchema.entries,
  agentId: v.number(),
  projectId: v.nullable(v.number()),
});

export type NoteBudgetOverviewRow = v.InferOutput<typeof NoteBudgetOverviewRowSchema>;

// PUT /api/v1/notes/budget/projects/:projectId: the project's own budget in tokens, or null to
// remove it so the hub-wide budget applies again. Bounds: HubSettings.ts noteBudgetTokens.
export const ProjectNoteBudgetInputSchema = v.strictObject({
  tokens: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(0), v.maxValue(200_000))),
});

export type ProjectNoteBudgetInput = v.InferOutput<typeof ProjectNoteBudgetInputSchema>;

// The answer to that PUT.
export const ProjectNoteBudgetSchema = v.object({
  projectId: v.number(),
  tokens: v.nullable(v.number()),
});

export type ProjectNoteBudget = v.InferOutput<typeof ProjectNoteBudgetSchema>;
