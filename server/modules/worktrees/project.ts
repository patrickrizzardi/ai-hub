import { join } from 'node:path';
import Project from '../../database/models/Project';
import { GithubUrlSchema } from '../../../shared/validation/Project';
import * as v from 'valibot';
import { repoGit } from '../git/repoGit';
import { hasPath } from '../git/repoGitRun';
import { repoPath } from './paths';
import { SecretsError } from '../secrets/errors';
import { readSecret } from '../secrets/store';
import { WorktreeError } from './errors';

/*
 * The project a git tool acts on, and the token it acts with. Two kinds: a project on GitHub, whose
 * repository is its stored githubUrl, read again on every call and taken apart into owner and repo
 * here, with no address or repository name ever coming from the agent; and a project with no GitHub
 * address, whose branches live only in the hub's own repository for it (paths.ts repoPath), so a
 * merge there (git_merge) is how its work lands. The token is the user's one GitHub token in the
 * secrets store (readSecret stamps its lastUsedAt), read for each call that reaches GitHub.
 *
 * repoProjectOf answers either kind, for the tools that work on the hub's repository alone
 * (worktrees, commits, status, the local merge); gitProjectOf answers a project on GitHub only, for
 * the tools that reach GitHub, and refuses the other kind saying what to use there instead.
 */

export interface RepoProject {
  id: number;
  userId: number;
  name: string;
  gitApproval: Project['gitApproval'];
  // owner/repo and owner on GitHub, or null for a project whose branches live in the hub only
  github: { slug: string; owner: string } | null;
  workspacePath: string | null;
  // the shared folder is the hub's checkout of its repository (migration 74; shared.ts)
  hubCheckout: boolean;
}

export interface GitProject extends RepoProject {
  github: { slug: string; owner: string };
  // owner/repo, as https://github.com/<slug> names it
  slug: string;
  owner: string;
}

export const NO_PROJECT =
  'This session is in no project, so it has no repository to work with. Move to a project first (change_project).';

const githubOf = (project: Project): RepoProject['github'] => {
  if (project.githubUrl === null) return null;
  // the stored address is already canonical; parsing it again is what keeps anything else out
  const canonical = v.safeParse(GithubUrlSchema, project.githubUrl);
  if (!canonical.success) throw new Error(`Project ${project.id} has a malformed githubUrl`);
  const slug = canonical.output.replace(/^https:\/\/github\.com\//, '');
  const [owner = ''] = slug.split('/');
  return { slug, owner };
};

// A project row as the git tools read it.
export const repoProjectFrom = (project: Project): RepoProject => ({
  id: project.id,
  userId: project.userId,
  name: project.name,
  gitApproval: project.gitApproval,
  github: githubOf(project),
  workspacePath: project.workspacePath,
  hubCheckout: project.hubCheckout,
});

export const repoProjectOf = async (
  userId: number,
  projectId: number | null,
): Promise<RepoProject> => {
  if (projectId === null) throw new WorktreeError(NO_PROJECT);
  const project = await Project.findOne({ where: { id: projectId, userId } });
  if (project === null) throw new WorktreeError("This session's project no longer exists.");
  return repoProjectFrom(project);
};

// What a GitHub-only tool says in a project with no GitHub repository.
export const notOnGithub = (name: string): string =>
  `The project ${name} has no GitHub repository: its branches live only in the hub's own repository, so nothing is pushed, and it has no pull requests, issues or checks. Land your worktree's work on the project's default branch with git_merge, or ask the owner to give the project a GitHub repository with git_attach_github.`;

// The project as a GitHub tool needs it; refuses a project with no GitHub repository.
export const asGithub = (project: RepoProject): GitProject => {
  if (project.github === null) throw new WorktreeError(notOnGithub(project.name));
  return { ...project, github: project.github, ...project.github };
};

export const gitProjectOf = async (userId: number, projectId: number | null): Promise<GitProject> =>
  asGithub(await repoProjectOf(userId, projectId));

/*
 * The ref a branch of the project is judged against in the hub's repository: on GitHub, the branch
 * as last fetched (refs/remotes/origin/<branch>); with no GitHub repository, the hub's own branch
 * (refs/heads/<branch>), which is where that project's work is kept.
 */
export const branchRefOf = (project: Pick<RepoProject, 'github'>, branch: string): string =>
  project.github === null ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`;

// The same for a project read by id alone (a worktree row's), or null when it is gone.
export const branchRefsOfProject = async (
  projectId: number,
): Promise<Pick<RepoProject, 'id' | 'github'> | null> => {
  const project = await Project.findOne({ where: { id: projectId } });
  return project === null ? null : { id: project.id, github: githubOf(project) };
};

/*
 * A project given a GitHub repository after it was made (projects/attach.ts) whose repository on
 * GitHub was empty keeps its work on the hub repository's own default branch until the first push
 * publishes that branch there (gated.ts push): this answers that branch while GitHub, as last
 * fetched, still has no branch at all and the hub's own default branch has a commit; null for every
 * other project, a project made from GitHub with an empty repository included (its hub repository
 * has no branch of its own).
 */
export const unpublishedDefault = async (
  project: Pick<RepoProject, 'id' | 'github'>,
): Promise<string | null> => {
  if (project.github === null) return null;
  const repoDir = repoPath(project.id);
  if (!(await hasPath(join(repoDir, 'HEAD')))) return null;
  if ((await repoGit.refsUnder(repoDir, 'refs/remotes/origin/')).size > 0) return null;
  const branch = await repoGit.localDefault(repoDir);
  if (branch === null || (await repoGit.tipOf(repoDir, `refs/heads/${branch}`)) === null) {
    return null;
  }
  return branch;
};

// The ref a worktree's base branch is read from: branchRefOf's, except the default branch of a
// project whose GitHub repository is still empty, which is the hub's own (unpublishedDefault).
export const baseRefOf = async (
  project: Pick<RepoProject, 'id' | 'github'>,
  branch: string,
): Promise<string> =>
  (await unpublishedDefault(project)) === branch
    ? `refs/heads/${branch}`
    : branchRefOf(project, branch);

export const NO_GIT_TOKEN =
  'The owner has no GitHub token in Settings › Secrets, so the hub cannot reach GitHub for this. The owner has to add one.';

export const gitTokenOf = async (userId: number): Promise<string> => {
  try {
    return await readSecret(userId, { kind: 'git' });
  } catch (error) {
    if (error instanceof SecretsError && error.kind === 'notFound') {
      throw new WorktreeError(NO_GIT_TOKEN);
    }
    throw error;
  }
};
