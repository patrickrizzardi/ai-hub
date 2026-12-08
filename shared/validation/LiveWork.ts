import * as v from 'valibot';

/*
 * Live work data for the Editor's mixing desk (docs/design/ui-standards.md "Editor"; server side in
 * server/modules/liveWork/): who is reading or editing which file in each of a project's worktrees,
 * every worktree's changed files, the files changed in two or more worktrees, and how busy each
 * worktree is. Owner only: another user's or a missing project answers 404.
 *
 * GET /api/v1/projects/:id/live  LiveWorkSnapshot, the whole state now. The client reloads it on
 *   page load and after every reconnect.
 *
 * Websocket (/api/v1/ws, Socket.ts). The client sends `liveWatch {projectId}` and is answered with
 * `liveWatching {projectId}` once it follows the project (a project that is not the user's is an
 * `error`); `liveUnwatch {projectId}` stops. A watching connection receives, for that project only:
 *   presence      { type: 'presence', entry: PresenceEntry }  one per tool call that reads or edits
 *                 a file, within 2 s of the call
 *   rowUpdated    kind 'worktreeLive', row: WorktreeLive  the worktree's whole row, whenever its
 *                 files or writesPerMinute change (within 2 s of an agent's write, within about 10 s
 *                 of any other write, such as a formatter, sed or the owner typing)
 *   collisions    { type: 'collisions', projectId, collisions: Collision[] }  the project's whole
 *                 list, whenever it changes
 * Events can be missed; the next GET snapshot is the truth. Expiring presence is the client's job:
 * an editing entry holds 15 s from `at`, a reading entry 8 s. The snapshot's `presence` holds only
 * the latest entry per worktree, path and kind that is still within those holds.
 *
 * Presence comes from agent sessions' tool calls, in sessions that have a live worktree in the
 * project (the owner's own worktree has no session, so it has no presence, but its files and
 * writesPerMinute are live like the others'). Read and NotebookRead are 'reading'; Grep and Glob
 * are 'reading' only when their target is one file; Edit, MultiEdit, Write and NotebookEdit are
 * 'editing'. A path outside the worktree is ignored. Shell reads are not tracked.
 */

export const presenceKinds = ['reading', 'editing'] as const;

export type PresenceKind = (typeof presenceKinds)[number];

// How long the client shows a presence entry after its `at`, per kind (milliseconds).
export const PRESENCE_HOLD_MS: Record<PresenceKind, number> = { editing: 15_000, reading: 8_000 };

export const PresenceEntrySchema = v.object({
  worktreeId: v.number(),
  // the session whose tool call it was
  sessionId: v.string(),
  agentName: v.string(),
  // relative to the worktree's root
  path: v.string(),
  kind: v.picklist(presenceKinds),
  // for editing: the first changed line (1-based) when it could be derived, else null; reading: null
  line: v.nullable(v.number()),
  // ISO text: when the tool call started
  at: v.string(),
});

export type PresenceEntry = v.InferOutput<typeof PresenceEntrySchema>;

export const changedFileStatuses = ['added', 'modified', 'deleted', 'renamed'] as const;

export type ChangedFileStatus = (typeof changedFileStatuses)[number];

/*
 * One file the worktree changed, compared with the merge-base of its branch and its base branch:
 * committed, uncommitted and untracked work all count. `baseRanges` are the hunks' ranges in the
 * base file's own line numbers, [start, end] 1-based and inclusive, sorted and not overlapping. A
 * pure insertion has no base lines, so its range is the single line it is inserted after
 * ([n, n]; [0, 0] at the top of the file). A file added in the worktree has none ([]); a deleted
 * file is one range over the whole base file. A binary file has additions and deletions 0 and no
 * ranges. An untracked file is `added`, its additions its line count, 0 when it is binary or over
 * 256 KiB.
 */
export const ChangedFileSchema = v.object({
  path: v.string(),
  status: v.picklist(changedFileStatuses),
  additions: v.number(),
  deletions: v.number(),
  baseRanges: v.array(v.tuple([v.number(), v.number()])),
});

export type ChangedFile = v.InferOutput<typeof ChangedFileSchema>;

// How many buckets writesPerMinute holds, one per minute: ten minutes, oldest first.
export const WRITE_METER_BUCKETS = 10;

export const WorktreeLiveSchema = v.object({
  projectId: v.number(),
  worktreeId: v.number(),
  branch: v.string(),
  // the base branch the changes are compared with (the worktree's baseBranch)
  base: v.string(),
  // the session working in it: the server sends its uuid string, null for the owner's own worktree
  sessionId: v.nullable(v.union([v.number(), v.string()])),
  // the session's agent name, null with no session
  agentName: v.nullable(v.string()),
  // true for the owner's own worktree (Worktree.ts kind 'owner')
  ownerWorktree: v.boolean(),
  files: v.array(ChangedFileSchema),
  // files written in each of the last 10 minutes, oldest first, the last bucket the minute now
  writesPerMinute: v.pipe(v.array(v.number()), v.length(WRITE_METER_BUCKETS)),
  // ISO text: when the files were last computed
  updatedAt: v.string(),
});

export type WorktreeLive = v.InferOutput<typeof WorktreeLiveSchema>;

export const collisionOverlaps = ['sameLines', 'differentLines'] as const;

/*
 * A path changed in two or more worktrees of the project. `sameLines` when any two of those
 * worktrees' baseRanges for the path intersect, or when either of the two added the path (an
 * add/add conflict) or changed it as a binary file (git cannot merge one); else `differentLines`.
 * Sorted by path, worktreeIds ascending.
 */
export const CollisionSchema = v.object({
  path: v.string(),
  worktreeIds: v.array(v.number()),
  overlap: v.picklist(collisionOverlaps),
});

export type Collision = v.InferOutput<typeof CollisionSchema>;

// GET /api/v1/projects/:id/live
export const LiveWorkSnapshotSchema = v.object({
  presence: v.array(PresenceEntrySchema),
  worktrees: v.array(WorktreeLiveSchema),
  collisions: v.array(CollisionSchema),
});

export type LiveWorkSnapshot = v.InferOutput<typeof LiveWorkSnapshotSchema>;

// Websocket, server to client (the three events above)
export const PresenceMessageSchema = v.object({
  type: v.literal('presence'),
  entry: PresenceEntrySchema,
});

export type PresenceMessage = v.InferOutput<typeof PresenceMessageSchema>;

export const CollisionsMessageSchema = v.object({
  type: v.literal('collisions'),
  projectId: v.number(),
  collisions: v.array(CollisionSchema),
});

export type CollisionsMessage = v.InferOutput<typeof CollisionsMessageSchema>;

// A rowUpdated message by shape (type 'rowUpdated', kind 'worktreeLive'), but sent to a project's
// watchers only and so not part of RowUpdated.ts's union, which is the owner's channel's.
export const WorktreeLiveMessageSchema = v.object({
  type: v.literal('rowUpdated'),
  kind: v.literal('worktreeLive'),
  row: WorktreeLiveSchema,
});

export type WorktreeLiveMessage = v.InferOutput<typeof WorktreeLiveMessageSchema>;

// Websocket, server to client: the answer to liveWatch
export const LiveWatchingMessageSchema = v.object({
  type: v.literal('liveWatching'),
  projectId: v.number(),
});

export type LiveWatchingMessage = v.InferOutput<typeof LiveWatchingMessageSchema>;

// Websocket, client to server (Socket.ts ClientMessageSchema)
const LiveProjectIdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

export const LiveWatchSchema = v.object({
  type: v.literal('liveWatch'),
  projectId: LiveProjectIdSchema,
});

export const LiveUnwatchSchema = v.object({
  type: v.literal('liveUnwatch'),
  projectId: LiveProjectIdSchema,
});
