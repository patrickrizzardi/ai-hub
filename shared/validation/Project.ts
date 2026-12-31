import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { LibraryNameSchema, OptionalDescriptionSchema } from './LibraryItem';
import type { GitAction, GitChangeFields } from './LibraryChange';

// Where a project's workspace is: 'cloning' while a clone from GitHub runs (it runs after the
// request that created the project answers), then 'ready', or 'failed' with `failure` set. A
// project made without an address is 'ready' at once. Only a 'ready' project can be launched in.
export const projectStatus = ['cloning', 'ready', 'failed'] as const;

/*
 * Which of an agent's gated git actions in this project wait for the owner (migration 79;
 * server/modules/worktrees/gated.ts), one switch per action: true records the action as an Inbox
 * request that runs only once the owner approves it, false runs it at once, as if approved.
 *   push            git_push of the session's worktree branch (never the default branch: git_push
 *                   refuses that one)
 *   prCreate        pr_create
 *   issueCreate     issue_create
 *   merge           pr_merge, and git_merge into the default branch of a project with no GitHub
 *                   repository. Three states (migration 160), not true or false: 'always' waits for
 *                   the owner every time; 'gated' lets a pr_merge through when the hub's door
 *                   verdict at the PR's current head is wouldAutoMerge (modules/autoMerge/
 *                   autoMerge.ts) and waits for the owner otherwise; 'never' runs at once. A
 *                   git_merge has no verdict, so 'gated' waits for it as 'always' does.
 *   worktreeRemove  worktree_remove of a worktree holding uncommitted or unpushed work (a clean
 *                   one is removed at once, whatever this says)
 *   workflowDispatch workflow_dispatch, which starts a GitHub Actions run (it can be a deploy)
 * Two actions wait whatever the switches say (gitWaitOf): a push that first publishes the
 * project's default branch to an empty GitHub repository, and git_attach_github.
 */
export const gitApprovalKeys = [
  'push',
  'prCreate',
  'issueCreate',
  'merge',
  'worktreeRemove',
  'workflowDispatch',
] as const;

export type GitApprovalKey = (typeof gitApprovalKeys)[number];

export const mergeApprovals = ['always', 'gated', 'never'] as const;

export type MergeApproval = (typeof mergeApprovals)[number];

export const GitApprovalsSchema = v.strictObject({
  push: v.boolean(),
  prCreate: v.boolean(),
  issueCreate: v.boolean(),
  merge: v.picklist(mergeApprovals),
  worktreeRemove: v.boolean(),
  workflowDispatch: v.boolean(),
});

export type GitApprovals = v.InferOutput<typeof GitApprovalsSchema>;

// A new project's: pushes, pull requests and issues run at once; a merge into the base branch,
// a removal that would throw work away and starting a workflow run wait for the owner ('always', the
// strictest merge setting). The column default (migrations 79, 147, 160 and 182) is this.
export const DEFAULT_GIT_APPROVALS: GitApprovals = {
  push: false,
  prCreate: false,
  issueCreate: false,
  merge: 'always',
  worktreeRemove: true,
  workflowDispatch: true,
};

/*
 * PUT /api/v1/projects/:id/git-approvals: the switches to change, each true (waits for the owner)
 * or false (runs at once); merge is 'always', 'gated' or 'never' (see above). A switch left out
 * keeps its stored value; a body naming none, or any other key, is refused.
 */
export const GitApprovalsUpdateSchema = v.pipe(
  v.strictObject({
    push: v.optional(v.boolean()),
    prCreate: v.optional(v.boolean()),
    issueCreate: v.optional(v.boolean()),
    merge: v.optional(v.picklist(mergeApprovals)),
    worktreeRemove: v.optional(v.boolean()),
    workflowDispatch: v.optional(v.boolean()),
  }),
  v.check(
    (patch) => Object.keys(patch).length > 0,
    `Name at least one of ${gitApprovalKeys.join(', ')}: merge is ${mergeApprovals.join(', ')}, the rest true or false`,
  ),
);

/*
 * What decides whether a git request waits for the owner: the project's switch for its action, or
 * 'always' for the two that wait whatever the switches say. A push with `base` set publishes the
 * project's default branch to an empty GitHub repository first (gated.ts publishDefault), the one
 * way anything reaches a repository's default branch without a pull request; attaching a GitHub
 * repository changes where the project's code goes.
 */
const WAIT_OF: Record<Exclude<GitAction, 'push'>, GitApprovalKey | 'always'> = {
  prCreate: 'prCreate',
  issueCreate: 'issueCreate',
  prMerge: 'merge',
  localMerge: 'merge',
  worktreeRemove: 'worktreeRemove',
  workflowDispatch: 'workflowDispatch',
  attachGithub: 'always',
};

export const gitWaitOf = (
  fields: Pick<GitChangeFields, 'action' | 'base'>,
): GitApprovalKey | 'always' => {
  if (fields.action === 'push') return fields.base === null ? 'push' : 'always';
  return WAIT_OF[fields.action];
};

export const waitsForOwner = (
  approvals: GitApprovals,
  fields: Pick<GitChangeFields, 'action' | 'base'>,
): boolean => {
  const key = gitWaitOf(fields);
  if (key === 'always') return true;
  if (key === 'merge') return approvals.merge !== 'never';
  return approvals[key];
};

export const DEFAULT_VERIFY_FAIL_LIMIT = 3;

export const VerifyFailLimitSchema = v.nullable(
  v.pipe(
    v.number(),
    v.integer('Must be a whole number, or null for no limit'),
    v.minValue(1, 'Must be at least 1, or null for no limit'),
  ),
);

export const VerifyFailLimitUpdateSchema = v.strictObject({ limit: VerifyFailLimitSchema });

// A project lives at a GitHub URL, a local workspace path, or both (a local clone); the database
// rejects one with neither. accountId is the Claude account it runs on: switchable, and set to
// null if that account is deleted. `failure` is fixed text a user may be shown, set exactly when
// the status is 'failed'; the clone's own output never reaches it. `description` is one line
// saying what the project is, '' for none (migration 55); agents read it in list_projects.
export const ProjectSchema = v.object({
  id: v.number(),
  userId: v.number(),
  accountId: v.nullable(v.number()),
  name: v.string(),
  description: v.string(),
  githubUrl: v.nullable(v.pipe(v.string(), v.url())),
  workspacePath: v.nullable(v.string()),
  status: v.picklist(projectStatus),
  failure: v.nullable(v.string()),
  gitApprovals: GitApprovalsSchema,
  verifyFailLimit: v.optional(VerifyFailLimitSchema),
  // whether the workspace is the hub's read-only checkout of the project's hub repository
  // (migration 74; server/modules/worktrees/shared.ts); optional for the same reason
  hubCheckout: v.optional(v.boolean()),
  pinPosition: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type ProjectAttributes = v.InferOutput<typeof ProjectSchema>;

export type ProjectCreationAttributes = Optional<
  ProjectAttributes,
  | 'id'
  | 'accountId'
  | 'description'
  | 'githubUrl'
  | 'workspacePath'
  | 'status'
  | 'failure'
  | 'gitApprovals'
  | 'verifyFailLimit'
  | 'hubCheckout'
  | 'pinPosition'
  | 'createdAt'
  | 'updatedAt'
>;

/*
 * The only repository address a project may be cloned from: https://github.com/<owner>/<repo>,
 * with an optional .git suffix. The value goes to `git clone` as an argument, so the pattern is
 * the whole defence: no other host or scheme (file://, ext:: and http:// would reach local files or
 * run a command), no userinfo, port, query, fragment or extra path, and nothing that can begin with
 * a dash. Owner is GitHub's account-name shape (letters, digits and single inner hyphens, up to 39).
 * Repo is letters, digits, dot, underscore and hyphen (a name like .github is real), up to 100.
 * Stored in one canonical form, without the .git suffix, so two spellings are one value.
 */
// The lookahead before the repo refuses "." and ".." (they match the character class but name no
// repository) and ".git" (no repository is called that), with or without a .git suffix after them.
const GITHUB_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/(?!(?:\.\.?|\.git)(?:\.git)?$)([A-Za-z0-9._-]{1,100}?)(?:\.git)?$/;

export const GithubUrlSchema = v.pipe(
  v.string(),
  v.regex(GITHUB_URL, 'Must look like https://github.com/owner/repo'),
  v.transform((url) => {
    const [, owner, repo] = GITHUB_URL.exec(url) ?? [];
    return `https://github.com/${owner}/${repo}`;
  }),
);

/*
 * What a user submits when creating a project; the output is what gets stored. Without githubUrl
 * the project starts as an empty local workspace with a git repository and no remote; with it, the
 * workspace is a clone. One object with an optional field rather than a union of two shapes: a
 * union reports a bad URL as a failure of the body as a whole, while this names the githubUrl
 * field in the 400, and a lenient first arm would quietly create an empty project and drop a
 * githubUrl it could not read.
 */
export const ProjectInputSchema = v.object({
  name: LibraryNameSchema,
  description: v.optional(OptionalDescriptionSchema, ''),
  githubUrl: v.optional(GithubUrlSchema),
});

/*
 * The one change to where a project lives: a GitHub repository given to a project that has none
 * (PUT /api/v1/projects/:id/github; server/modules/projects/attach.ts), checked with the same
 * address rule a create takes. A project's address is never changed or taken away once set.
 */
export const ProjectGithubSchema = v.object({ githubUrl: GithubUrlSchema });

// A name and a description are the only edits a project update makes; where it lives changes only
// by the attach above, and its git approvals by their own route (GitApprovalsUpdateSchema). A
// description left out keeps the stored one; '' clears it.
export const ProjectUpdateSchema = v.object({
  name: LibraryNameSchema,
  description: v.optional(OptionalDescriptionSchema),
});

export const ProjectPinsSchema = v.strictObject({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.safeInteger('Must be a whole project id'), v.minValue(1))),
    v.check((ids) => new Set(ids).size === ids.length, 'A project can be pinned only once'),
  ),
});

export type ProjectInput = v.InferOutput<typeof ProjectInputSchema>;
