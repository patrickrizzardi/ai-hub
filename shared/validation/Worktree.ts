import * as v from 'valibot';

/*
 * A git worktree (worktrees, migrations 71 and 86; server/modules/worktrees/): a checkout of one
 * branch of a project's repository, in a folder of its own under WORKTREES_ROOT. Two kinds:
 *
 *   agent  a session's: where that one session works while it is live. The hub creates it when the
 *          session's agent asks (worktree_create, or a dispatch), runs every commit, push and merge
 *          for it (the git_* and pr_* hub tools), and removes it when its pull request is merged,
 *          when its session has been retired and idle long enough, when its session has been idle
 *          an hour and it holds nothing unsaved, or when the agent or the owner removes it.
 *   owner  the owner's own, made from the Editor (POST /api/v1/projects/:id/worktrees). It has no
 *          session, so nothing a session does or stops doing removes it, and no agent's tool lists or
 *          touches it. Only the owner commits in it, pushes it, opens its pull request (the
 *          Editor's hub bar) or removes it.
 *
 * status:
 *   active          live: its folder is there and its session works in it
 *   needsAttention  live, but something wants it gone (its pull request merged, its branch deleted
 *                   on GitHub, its session retired and idle, its folder found gone, a removal cut
 *                   short) while it holds uncommitted or unpushed work; `attention` says what. The
 *                   hub's own clean-up never throws that work away: only the owner's removal, or a
 *                   worktree_remove the owner approved or the project's switch let run, does
 *   merged          removed because its pull request was merged
 *   abandoned       removed because its session was retired and idle past the setting, or idle
 *                   for an hour with nothing unsaved in the worktree
 *   removed         removed by the worktree_remove tool, an approval of one, or the owner; because
 *                   its branch was deleted on GitHub or its folder was found gone with nothing
 *                   unpushed; or closed by a create that failed
 * The last three are final: the folder and the local branch are gone and removedAt is set.
 *
 * GET /api/v1/worktrees?status=live|needsAttention|all   WorktreeView[], newest first, the
 *   signed-in user's only, both kinds; status defaults to live (active and needsAttention together).
 *   Each view carries its project's `defaultBranch` (read again on every answer and push, no
 *   network), so a client can tell a base that is the default branch from another.
 * POST /api/v1/projects/:id/worktrees  { base? }  makes a worktree of the owner's own in that
 *   project, answering its WorktreeView, 201. Its branch is the hub's choice: the owner's name and
 *   the project's, lowercased, joined by dashes (patrick-shop), with -2, -3 and on added while that
 *   name is taken by any branch, local or on GitHub. It starts at the base's tip: on GitHub as last
 *   fetched, or the hub repository's own default branch. `base` left out is the project's default
 *   branch; a project with no GitHub repository, or one whose default branch is not published yet,
 *   takes only that. A base that does not exist answers 409; another user's or a missing project
 *   404; a project on GitHub when the owner has no GitHub token, 409.
 * DELETE /api/v1/worktrees/:id  { acknowledgeLostWork?, lossToken? }  the owner's removal of one
 *   live worktree of either kind, its folder and its local branch, answering the row as removed,
 *   its editor stopped first. One that holds work not on GitHub (uncommitted changes, unpushed
 *   commits not on GitHub, a merge in progress; in a project with no GitHub repository, commits not
 *   merged into its base) is
 *   refused 409, saying what (`lost`, in words), with a lossToken naming exactly that work; it is
 *   removed only when the request
 *   sends acknowledgeLostWork true and that lossToken, and the work is still exactly that. One whose
 *   session has a run going is refused 409. Another user's or a missing one answers 404, a final
 *   one 409. The session's next run works in the project's shared folder, read-only; nothing
 *   wakes it.
 * A change the hub makes later (the reconcile pass marking one needsAttention or removing it, which
 * for an owner worktree is only finishing the owner's own removal cut short, or closing one whose
 * folder went with nothing in it)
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

export const worktreeKinds = ['agent', 'owner'] as const;

export type WorktreeKind = (typeof worktreeKinds)[number];

export const WorktreeViewSchema = v.object({
  id: v.number(),
  projectId: v.number(),
  // an agent's session's, or the owner's own
  kind: v.picklist(worktreeKinds),
  // null for an owner worktree, and for an agent's once its session is deleted
  sessionId: v.nullable(v.string()),
  branch: v.string(),
  baseBranch: v.string(),
  // the project's default branch as the hub reads it now (GitHub's as last fetched, the hub's own
  // while it is not published, or the hub repository's HEAD with no GitHub repository); null when
  // the project has no repository yet or GitHub's default branch was never learned
  defaultBranch: v.nullable(v.string()),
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

// POST /api/v1/projects/:id/worktrees: the branch a worktree of the owner's starts from; left out,
// the project's default branch.
export const OwnerWorktreeCreateSchema = v.object({
  base: v.optional(
    v.pipe(
      v.string('base must be a branch name'),
      // names the typed value: the Editor shows this message and nothing else about the base, so
      // without it the owner would not see which base was refused
      v.check(
        isBranchName,
        (issue) =>
          `base must be a branch name, but "${issue.input}" is not one: ${BRANCH_NAME_RULE}`,
      ),
    ),
  ),
});

// DELETE /api/v1/worktrees/:id: left out, acknowledgeLostWork is false and unsaved work refuses it;
// lossToken is the one the refusal gave.
export const WorktreeRemoveSchema = v.object({
  acknowledgeLostWork: v.optional(v.boolean(), false),
  lossToken: v.optional(v.string()),
});

/*
 * The owner's own git in a live worktree, from the Editor's hub bar (server/modules/worktrees/
 * ownerChanges.ts): what is changed and not committed, a commit of it, and throwing it away. The
 * editor itself cannot write the repository (docs/editor.md), so these are the only way the owner
 * commits or discards there. Each is the signed-in user's own live worktree only: another user's
 * or a missing one answers 404; one that is removed, being removed, or whose folder is gone, 409.
 *
 * GET  /api/v1/worktrees/:id/changes  WorktreeChangesView: every changed path against HEAD, staged
 *   or not, untracked files included and ignored ones left out, sorted by path.
 * POST /api/v1/worktrees/:id/commit   { message, paths }  commits every change on the worktree's
 *   branch as the owner (a deletion as one), answering WorktreeCommitResult. `paths` is the list the
 *   owner saw, and must be exactly the paths changed now: refused 409, changing nothing, when one was
 *   added or went since (git commits the whole index, so a commit of fewer would carry files the
 *   owner never saw). A file whose contents changed since is committed as it is now. Never pushes
 *   (the publish routes below do).
 * POST /api/v1/worktrees/:id/discard  { token }  throws away every change the list named when it
 *   answered `token`: tracked files go back to HEAD, untracked files are deleted, ignored files are
 *   kept. Refused 409, changing nothing, when anything changed since (the worktree's agent may still
 *   be writing): read the list again and ask with its token. Answers WorktreeDiscardResult.
 * Both writes are refused 409 while a merge is in progress (the agent's git_sync finishes or aborts
 * it) and run under the project's git lock, one at a time with the agents' own git.
 *
 * A file's status: M changed, A added to the index, D deleted, T changed type (a file became a
 * link), U untracked (new, never committed), C conflicted by a merge.
 */
export const worktreeChangeStatuses = ['M', 'A', 'D', 'T', 'U', 'C'] as const;

export type WorktreeChangeStatus = (typeof worktreeChangeStatuses)[number];

export const WorktreeChangedFileSchema = v.object({
  // relative to the worktree's top folder
  path: v.string(),
  status: v.picklist(worktreeChangeStatuses),
  // lines added and removed against HEAD; null for a binary file, or an untracked one too large to
  // count (over 256 KiB)
  added: v.nullable(v.number()),
  removed: v.nullable(v.number()),
});

export type WorktreeChangedFile = v.InferOutput<typeof WorktreeChangedFileSchema>;

export const WorktreeChangesViewSchema = v.object({
  worktreeId: v.number(),
  branch: v.string(),
  // a merge from git_sync is waiting to be committed or aborted: commit and discard are refused
  merging: v.boolean(),
  files: v.array(WorktreeChangedFileSchema),
  // names exactly these changes, as the files are on disk now; a discard sends it back
  token: v.string(),
});

export type WorktreeChangesView = v.InferOutput<typeof WorktreeChangesViewSchema>;

// POST /api/v1/worktrees/:id/commit
export const WorktreeCommitSchema = v.object({
  message: v.pipe(
    v.string('message must be text'),
    v.trim(),
    v.minLength(1, 'Write a commit message'),
    v.maxLength(10_000, 'A commit message is at most 10,000 characters'),
    v.check((text) => !text.includes('\0'), 'A commit message cannot hold a NUL character'),
  ),
  paths: v.pipe(
    v.array(v.string('Each path must be text'), 'paths must be a list of the files to commit'),
    v.minLength(1, 'Name at least one file to commit'),
    v.maxLength(5_000, 'At most 5,000 files in one commit'),
  ),
});

export const WorktreeCommitResultSchema = v.object({
  // the new commit
  sha: v.string(),
  // the worktree's changes after it
  changes: WorktreeChangesViewSchema,
});

export type WorktreeCommitResult = v.InferOutput<typeof WorktreeCommitResultSchema>;

// POST /api/v1/worktrees/:id/discard
export const WorktreeDiscardSchema = v.object({
  token: v.pipe(v.string('token must be the one the changes list gave'), v.minLength(1)),
});

/*
 * The owner's own push and pull request, from the Editor's hub bar (server/modules/worktrees/
 * ownerPublish.ts). Each route is for the signed-in user's own worktree of kind owner, live, with
 * its folder there: another user's or a missing worktree answers 404; an agent's worktree (the
 * agents push their own, through their git tools) and one that is removed, being removed, or whose
 * folder is gone answer 409. No approval waits: the owner is the approver. Each refusal below
 * answers { error } with words written to be shown.
 *
 * GET  /api/v1/worktrees/:id/publish  WorktreePublishView: where the branch stands against GitHub,
 *   read from the hub's repository as last fetched or pushed, with no call to GitHub. Answers 200
 *   in a project with no GitHub repository too, with `github` false: the Editor hides the push
 *   group there, and the routes below refuse.
 * POST /api/v1/worktrees/:id/push  (no body)  pushes the worktree's committed HEAD to the branch of
 *   the same name on GitHub with the hub's stored GitHub token, never forced, answering
 *   WorktreePushResult. 409, pushing nothing, for: a project with no GitHub repository; no GitHub
 *   token saved; a branch that is the repository's default or protected on GitHub; a branch with no
 *   commit; a project whose default branch is not on GitHub yet. GitHub refusing
 *   because the branch there has commits this one lacks (non-fast-forward) answers 409 with an
 *   error saying so and that nothing was pushed. A branch already at that commit on GitHub answers
 *   200 with outcome upToDate. Runs under the project's git lock, one at a time with the agents'
 *   own git.
 * POST /api/v1/worktrees/:id/pull-request  WorktreeOpenPullSchema  opens a pull request from the
 *   worktree's branch into `base` (default: the worktree's baseBranch), answering
 *   WorktreePullRequestResult, 201 when it made one. If the branch already has an open pull request
 *   that one is answered, 200, alreadyOpen true, and the body's fields are ignored. 409, opening
 *   nothing, for: the same refusals as the push except the non-fast-forward; a branch not on
 *   GitHub at its latest commit (push it first); a branch that is the default or protected. GitHub
 *   refusing the pull request (no changes between the branches, a base that is not there) answers
 *   409 with GitHub's reason in the error. Invalid input answers 400 with `issues`.
 * The same view is pushed: whenever this answer would be different (HEAD moved, GitHub's copy of
 * the branch or its base moved, a pull request was recorded, the project's GitHub repository
 * changed) the owner's connections receive a rowUpdated of kind worktreePublish carrying it
 * (RowUpdated.ts), with no polling; the first one for a worktree is its standing when the hub first
 * read it.
 * Both writes record the pull request or pushed commit on the worktree and send its row as a
 * `worktree` rowUpdated, as the agents' pushes do.
 */

export const WorktreePullRequestRefSchema = v.object({
  number: v.number(),
  url: v.string(),
});

export type WorktreePullRequestRef = v.InferOutput<typeof WorktreePullRequestRefSchema>;

export const WorktreePublishViewSchema = v.object({
  worktreeId: v.number(),
  branch: v.string(),
  // the branch a pull request goes into by default (the worktree's base)
  baseBranch: v.string(),
  // the project has a GitHub repository; false: nothing pushes, the group is hidden
  github: v.boolean(),
  // the worktree's committed HEAD; null for a branch with no commit
  head: v.nullable(v.string()),
  // commits on the branch that are on neither GitHub's copy of it (as last fetched or pushed) nor
  // its base: the count the bar shows as "not on GitHub"
  unpushed: v.number(),
  // GitHub's copy of the branch is exactly at HEAD (false with no GitHub repository)
  onGithub: v.boolean(),
  // the subject line of the latest commit, for the pull request title's prefill; null with none
  latestSubject: v.nullable(v.string()),
  // the pull request the hub recorded for this branch when it opened or found one (a pull request
  // made on GitHub's own site is found when Open PR is pressed); null before one
  pullRequest: v.nullable(WorktreePullRequestRefSchema),
});

export type WorktreePublishView = v.InferOutput<typeof WorktreePublishViewSchema>;

export const WorktreePushResultSchema = v.object({
  // pushed: GitHub took new commits; upToDate: it already had this commit
  outcome: v.picklist(['pushed', 'upToDate']),
  // the commit GitHub's branch is at now
  sha: v.string(),
  publish: WorktreePublishViewSchema,
});

export type WorktreePushResult = v.InferOutput<typeof WorktreePushResultSchema>;

// POST /api/v1/worktrees/:id/pull-request
export const WorktreeOpenPullSchema = v.object({
  title: v.pipe(
    v.string('title must be text'),
    v.trim(),
    v.minLength(1, 'Write a title for the pull request'),
    v.maxLength(256, 'A pull request title is at most 256 characters'),
  ),
  // left out: the worktree's baseBranch
  base: v.optional(
    v.pipe(
      v.string('base must be a branch name'),
      v.check(
        isBranchName,
        (issue) =>
          `base must be a branch name, but "${issue.input}" is not one: ${BRANCH_NAME_RULE}`,
      ),
    ),
  ),
  // left out: no description
  body: v.optional(
    v.pipe(
      v.string('body must be text'),
      v.maxLength(60_000, 'A pull request description is at most 60,000 characters'),
      v.check((text) => !text.includes('\0'), 'A description cannot hold a NUL character'),
    ),
    '',
  ),
  // left out: a ready pull request, not a draft
  draft: v.optional(v.boolean('draft must be true or false'), false),
});

export type WorktreeOpenPull = v.InferInput<typeof WorktreeOpenPullSchema>;

export const WorktreePullRequestResultSchema = v.object({
  ...WorktreePullRequestRefSchema.entries,
  // the branch already had an open pull request, which is the one answered; nothing was made
  alreadyOpen: v.boolean(),
  publish: WorktreePublishViewSchema,
});

export type WorktreePullRequestResult = v.InferOutput<typeof WorktreePullRequestResultSchema>;

export const WorktreeDiscardResultSchema = v.object({
  // the paths thrown away, as the list named them
  discarded: v.array(v.string()),
  changes: WorktreeChangesViewSchema,
});

export type WorktreeDiscardResult = v.InferOutput<typeof WorktreeDiscardResultSchema>;
