import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { LibraryNameSchema, OptionalDescriptionSchema } from './LibraryItem';

// Where a project's workspace is: 'cloning' while a clone from GitHub runs (it runs after the
// request that created the project answers), then 'ready', or 'failed' with `failure` set. A
// project made without an address is 'ready' at once. Only a 'ready' project can be launched in.
export const projectStatus = ['cloning', 'ready', 'failed'] as const;

/*
 * Whether an agent's gated git actions in this project wait for the owner (migration 71;
 * server/modules/worktrees/gated.ts): 'ask', the default, records each push, pull request opened or
 * merged, issue opened and removal of a worktree holding unsaved work as an Inbox request that
 * runs only once the owner approves it; 'auto' runs them at once, as if approved.
 */
export const projectGitApprovals = ['ask', 'auto'] as const;

export type ProjectGitApproval = (typeof projectGitApprovals)[number];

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
  // every row has it; optional here only so a client fixture written before it still type-checks
  // (.claude/plans/parked.md, "The project's git approval switch and the needsAttention worktrees
  // have no UI")
  gitApproval: v.optional(v.picklist(projectGitApprovals)),
  // whether the workspace is the hub's read-only checkout of the project's hub repository
  // (migration 74; server/modules/worktrees/shared.ts); optional for the same reason
  hubCheckout: v.optional(v.boolean()),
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
  | 'gitApproval'
  | 'hubCheckout'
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

// A name, a description and the git approval switch are the only edits a project update makes;
// where it lives changes only by the attach above. A description or a gitApproval left out keeps
// the stored one; '' clears the description.
export const ProjectUpdateSchema = v.object({
  name: LibraryNameSchema,
  description: v.optional(OptionalDescriptionSchema),
  gitApproval: v.optional(v.picklist(projectGitApprovals, 'gitApproval must be ask or auto')),
});

export type ProjectInput = v.InferOutput<typeof ProjectInputSchema>;
