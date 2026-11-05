import { join } from 'node:path';
import * as v from 'valibot';
import Project from '../../database/models/Project';
import { GithubUrlSchema, ProjectGithubSchema } from '../../../shared/validation/Project';
import { GitError } from '../git/errors';
import { shortSha as short } from '../git/git';
import { REMOTE_HEAD } from '../git/hubRepo';
import { repoGit } from '../git/repoGit';
import { hasPath } from '../git/repoGitRun';
import { LibraryError } from '../library/errors';
import { publishRowUpdated } from '../library/rowUpdated';
import { shownText, WorktreeError } from '../worktrees/errors';
import { withProjectLock } from '../worktrees/lock';
import { repoPath } from '../worktrees/paths';
import { gitTokenOf, repoProjectFrom } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { refreshShared, syncShared } from '../worktrees/shared';

/*
 * Giving a project with no GitHub repository one after it was made: the owner from the project's
 * settings (PUT /api/v1/projects/:id/github), or an agent's git_attach_github once the owner
 * approves it in the Inbox (worktrees/gated.ts, action attachGithub). Afterwards the project is a
 * GitHub project like one made from GitHub: its githubUrl is set, the hub repository holds GitHub's
 * branches as refs/remotes/origin/* with GitHub's default branch as refs/remotes/origin/HEAD, and
 * every git tool reads those (worktrees/project.ts). No remote is written into the repository's
 * config: as for every project, the address is built from the stored githubUrl on each fetch and
 * push (git/repoGit.ts), so the stored row is the one place the attach lives.
 *
 * It never pushes and never merges or rewrites a commit. Under the project's lock it fetches every
 * branch with the owner's GitHub token (the path every fetch takes), learns GitHub's default branch,
 * and judges the hub's own default branch (its HEAD, where git_merge landed the project's work)
 * against it:
 *  - GitHub's repository has no branch: nothing moves; the hub's default branch stays where it is,
 *    worktrees start from it, and the first approved git_push publishes it (gated.ts push);
 *  - the hub's default branch is GitHub's default branch or in its history: the shared folder moves
 *    to GitHub's tip, the way every refresh moves it (shared.ts syncShared);
 *  - GitHub's default branch is behind the hub's, the two have gone separate ways, or they share no
 *    commit: refused, saying what differs and what the owner can do.
 * The row's githubUrl is written last, one conditional UPDATE; anything that fails before it takes
 * the fetched refs away again and puts the shared folder back, so the project stays a working local
 * project. Existing worktrees and their branches are not touched. Attaching the URL the project has
 * already is answered as done; attaching another to a project that has one is refused (no
 * re-pointing, no detaching).
 */

const NOT_ATTACHED = 'nothing was changed';

const commits = (count: number): string => `${count} ${count === 1 ? 'commit' : 'commits'}`;

// What an attach did, for the approval's answer and the agent's decision message.
export interface Attached {
  project: Project;
  text: string;
}

// Refuses what no attach is for: a project already on GitHub elsewhere, not ready, or not converted.
const refuseUnfit = (project: Project, githubUrl: string): void => {
  if (project.githubUrl !== null && project.githubUrl !== githubUrl) {
    throw new WorktreeError(
      `The project ${project.name} is already on GitHub at ${project.githubUrl}. The hub does not move a project to another repository, so ${NOT_ATTACHED}.`,
    );
  }
  if (project.status !== 'ready') {
    throw new WorktreeError(
      `The project ${project.name} is not ready (${project.status}), so no GitHub repository can be attached to it.`,
    );
  }
  if (!project.hubCheckout) {
    throw new WorktreeError(
      `The project ${project.name} has not been moved onto the hub's own repository yet, so no GitHub repository can be attached to it. The owner has to run the workspace conversion first.`,
    );
  }
};

// The hub's default branch against GitHub's, as fetched: what moves, or why it is refused.
const judge = async (
  repoDir: string,
  { slug, local, localTip }: { slug: string; local: string; localTip: string | null },
  remote: string | null,
): Promise<string> => {
  if ((await repoGit.refsUnder(repoDir, 'refs/remotes/origin/')).size === 0) {
    return `github.com/${slug} is empty, so nothing moved: worktrees start from the hub's ${local}, and the first approved git_push publishes it there as the repository's first branch.`;
  }
  const remoteTip = remote === null ? null : await repoGit.tipOf(repoDir, REMOTE_HEAD);
  if (remote === null || remoteTip === null) {
    throw new WorktreeError(
      `github.com/${slug} has branches but GitHub names none of them as its default branch, so the hub cannot tell which one this project's ${local} should follow, and ${NOT_ATTACHED}.`,
    );
  }
  if (localTip === null || (await repoGit.isAncestor(repoDir, localTip, remoteTip))) {
    return `The project's shared folder now follows ${remote} on GitHub, at ${short(remoteTip)}.`;
  }
  const base = await repoGit.mergeBase(repoDir, localTip, remoteTip);
  if (base === null) {
    throw new WorktreeError(
      `github.com/${slug} has history that shares no commit with this project's ${local}, so attaching it would strand one of the two, and ${NOT_ATTACHED}. Attach an empty GitHub repository (made with no README, licence or .gitignore), whose first push then publishes ${local}, or one whose ${remote} was made from this project's history.`,
    );
  }
  const ahead = await repoGit.countNotIn(repoDir, localTip, [remoteTip]);
  const behind = await repoGit.countNotIn(repoDir, remoteTip, [localTip]);
  if (behind === 0) {
    throw new WorktreeError(
      `${remote} on github.com/${slug} is ${commits(ahead)} behind this project's ${local}, and the hub never pushes onto a default branch that already has commits, so ${NOT_ATTACHED}. Attach an empty GitHub repository instead, whose first push then publishes ${local}.`,
    );
  }
  throw new WorktreeError(
    `${remote} on github.com/${slug} and this project's ${local} have gone separate ways since commit ${short(base)}: ${commits(ahead)} here are not on GitHub and ${commits(behind)} on GitHub are not here. The hub never merges or rewrites either side, so ${NOT_ATTACHED}. Attach an empty GitHub repository instead, or bring GitHub's ${remote} up to include this project's commits first.`,
  );
};

// The fetch and the judgement, under the project's lock; undone when anything fails (see the header).
const attachHeld = async (project: Project, githubUrl: string): Promise<Attached> => {
  const local = repoProjectFrom(project);
  const repoDir = repoPath(project.id);
  if (!(await hasPath(join(repoDir, 'HEAD')))) {
    throw new WorktreeError(
      `The project ${project.name} has no hub repository, so no GitHub repository can be attached to it.`,
    );
  }
  const slug = githubUrl.replace(/^https:\/\/github\.com\//, '');
  const [owner = ''] = slug.split('/');
  const view: RepoProject = { ...local, github: { slug, owner } };
  const token = await gitTokenOf(project.userId);
  const defaultBranch = (await repoGit.localDefault(repoDir)) ?? 'main';
  const localTip = await repoGit.tipOf(repoDir, `refs/heads/${defaultBranch}`);
  let moved = false;
  try {
    try {
      await repoGit.fetch(repoDir, slug, token);
    } catch (error) {
      if (error instanceof GitError && error.kind === 'remoteFailed') {
        throw new WorktreeError(
          `GitHub did not let the hub fetch github.com/${slug}: check the address, and that the GitHub token in Settings › Secrets can read and write that repository's contents. Nothing was changed.`,
        );
      }
      throw error;
    }
    const remote = await repoGit.learnRemoteHead(repoDir, slug, token);
    const text = await judge(repoDir, { slug, local: defaultBranch, localTip }, remote);
    moved = true;
    await syncShared(view);
    const [count, [updated]] = await Project.update(
      { githubUrl },
      { where: { id: project.id, userId: project.userId, githubUrl: null }, returning: true },
    );
    if (count === 0 || updated === undefined) {
      throw new WorktreeError(`The project ${project.name} changed meanwhile; ${NOT_ATTACHED}.`);
    }
    return { project: updated, text: `Attached github.com/${slug} to ${project.name}. ${text}` };
  } catch (error) {
    try {
      await repoGit.dropRemoteRefs(repoDir);
      if (moved) await refreshShared(local);
    } catch (cleanup) {
      console.error(`Undoing the attach of project ${project.id} failed`, cleanup);
    }
    throw error;
  }
};

/*
 * Attaches `githubUrl` (any spelling GithubUrlSchema takes) to the user's project; a project that has
 * it already is answered as it is. Throws a WorktreeError (or the token's) written to be shown when
 * it is refused, a LibraryError notFound for a project that is not the user's.
 */
export const attachGithub = async (
  userId: number,
  projectId: number,
  url: string,
): Promise<Attached> => {
  const githubUrl = v.parse(GithubUrlSchema, url);
  const attached = await withProjectLock(projectId, async () => {
    const project = await Project.findOne({ where: { id: projectId, userId } });
    if (project === null) throw new LibraryError('No such project', 'notFound');
    if (project.githubUrl === githubUrl) {
      return { project, text: `${project.name} is on ${githubUrl} already; nothing changed.` };
    }
    refuseUnfit(project, githubUrl);
    return attachHeld(project, githubUrl);
  });
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'project',
    row: attached.project.get({ plain: true }),
  });
  return attached;
};

// The owner's REST attach: the body's githubUrl, the full row back, a refusal as a 409 in its words.
export const attachProjectGithub = async (
  userId: number,
  projectId: number,
  input: unknown,
): Promise<Project> => {
  const { githubUrl } = v.parse(ProjectGithubSchema, input);
  try {
    return (await attachGithub(userId, projectId, githubUrl)).project;
  } catch (error) {
    const text = shownText(error);
    if (text !== null) throw new LibraryError(text, 'conflict');
    throw error;
  }
};
