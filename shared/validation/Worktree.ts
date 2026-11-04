import * as v from 'valibot';

/*
 * A session's git worktree (worktrees, migration 71; server/modules/worktrees/): a checkout of one
 * branch of a project's GitHub repository, in a folder of its own under WORKTREES_ROOT, where that
 * one session works while it is live. The hub creates it when the session's agent asks
 * (worktree_create), runs every commit, push and merge for it (the git_* and pr_* hub tools), and
 * removes it when its pull request is merged, when its session has been retired and idle long
 * enough, or when the agent or the owner removes it.
 *
 * status:
 *   active          live: its folder is there and its session works in it
 *   needsAttention  live, but something wants it gone (its pull request merged, its branch deleted
 *                   on GitHub, its session retired and idle, its folder found gone, a removal cut
 *                   short) while it holds uncommitted or unpushed work; `attention` says what. The
 *                   hub's own clean-up never throws that work away: only the owner's removal, or a
 *                   worktree_remove the owner approved or the project's 'auto' switch let run, does
 *   merged          removed because its pull request was merged
 *   abandoned       removed because its session was retired and idle past the setting
 *   removed         removed by the worktree_remove tool, an approval of one, or the owner; because
 *                   its branch was deleted on GitHub or its folder was found gone with nothing
 *                   unpushed; or closed by a create that failed
 * The last three are final: the folder and the local branch are gone and removedAt is set.
 *
 * GET /api/v1/worktrees?status=live|needsAttention|all   WorktreeView[], newest first, the
 *   signed-in user's only; status defaults to live (active and needsAttention together).
 * DELETE /api/v1/worktrees/:id  { acknowledgeLostWork?, lossToken? }  the owner's removal of one
 *   live worktree, its folder and its local branch, answering the row as removed. One that holds
 *   work not on GitHub (uncommitted changes, unpushed commits, a merge in progress) is refused 409,
 *   saying what, with a lossToken naming exactly that work; it is removed only when the request
 *   sends acknowledgeLostWork true and that lossToken, and the work is still exactly that. One whose
 *   session has a run going is refused 409. Another user's or a missing one answers 404, a final
 *   one 409. The session's next run works in the project's shared folder, read-only; nothing
 *   wakes it.
 * A change the hub makes later (the reconcile pass marking one needsAttention or removing it)
 * reaches the owner's clients as a rowUpdated message of kind worktree carrying the view (RowUpdated.ts).
 * Times are ISO text, as they arrive in JSON.
 */

export const worktreeStatuses = [
  'active',
  'needsAttention',
  'merged',
  'abandoned',
  'removed',
] as const;

export type WorktreeStatus = (typeof worktreeStatuses)[number];

// The statuses of a worktree whose folder is still there.
export const liveWorktreeStatuses = [
  'active',
  'needsAttention',
] as const satisfies ReadonlyArray<WorktreeStatus>;

// Why a worktree went: the final status its removal ends in.
export const worktreeRemovalReasons = [
  'merged',
  'abandoned',
  'removed',
] as const satisfies ReadonlyArray<WorktreeStatus>;

export type WorktreeRemovalReason = (typeof worktreeRemovalReasons)[number];

export const WorktreeViewSchema = v.object({
  id: v.number(),
  projectId: v.number(),
  // null once the session is deleted
  sessionId: v.nullable(v.string()),
  branch: v.string(),
  baseBranch: v.string(),
  path: v.string(),
  status: v.picklist(worktreeStatuses),
  // what holds a needsAttention worktree back, null for any other status
  attention: v.nullable(v.string()),
  // the pull request pr_create opened for its branch, null before one
  prNumber: v.nullable(v.number()),
  createdAt: v.string(),
  updatedAt: v.string(),
  mergedAt: v.nullable(v.string()),
  removedAt: v.nullable(v.string()),
});

export type WorktreeView = v.InferOutput<typeof WorktreeViewSchema>;

export const WorktreeQuerySchema = v.object({
  status: v.optional(
    v.picklist(['live', 'needsAttention', 'all'], 'status must be live, needsAttention or all'),
    'live',
  ),
});

/*
 * A branch name the hub will create, push or check out: what `git check-ref-format --branch`
 * accepts, narrowed to letters, digits and . _ / -, so no name can be read as an option, a revision
 * expression or a path outside refs/heads, and never HEAD, which git reads as the current commit.
 * At most 200 characters; no component that starts with a
 * dot or ends in .lock, no "..", "//" or "@{", and no leading dash or trailing dot or slash.
 */
const BRANCH_CHARS = /^[A-Za-z0-9._/-]{1,200}$/;

export const isBranchName = (name: string): boolean =>
  BRANCH_CHARS.test(name) &&
  name !== 'HEAD' &&
  !name.startsWith('-') &&
  !name.endsWith('.') &&
  !name.endsWith('/') &&
  !name.includes('..') &&
  !name.includes('//') &&
  name.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));

export const BRANCH_NAME_RULE =
  'not HEAD; letters, digits and . _ / - only, at most 200 characters, not starting with - or ending in . or /, with no "..", "//", no part starting with a dot and no part ending in .lock';

// DELETE /api/v1/worktrees/:id: left out, acknowledgeLostWork is false and unsaved work refuses it;
// lossToken is the one the refusal gave.
export const WorktreeRemoveSchema = v.object({
  acknowledgeLostWork: v.optional(v.boolean(), false),
  lossToken: v.optional(v.string()),
});
