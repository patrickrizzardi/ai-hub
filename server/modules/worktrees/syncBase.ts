import { isBranchName } from '../../../shared/validation/Worktree';
import type Worktree from '../../database/models/Worktree';
import { repoGit } from '../git/repoGit';
import { WorktreeError } from './errors';
import { branchRefusal } from './lifecycle';
import { baseRefOf } from './project';
import type { RepoProject } from './project';

/*
 * The branch git_sync brings in. Left out, it is the worktree's recorded base; named, it is that
 * branch, and the merge re-points the recorded base to it (hubGitLocal.ts sync), which is how a
 * branch stacked on a feature branch that was squash-merged takes the default branch in and has its
 * pull request, diff and ahead/behind follow it. Checked in two steps around the fetch: the name
 * before it (cheap, no network), the branch's existence after it.
 */

// Refuses a named base that cannot be used, before anything is fetched. Cost: O(1) plus one local
// git read of the hub repository's default branch in a project with no GitHub repository.
export const refuseSyncBase = async (
  project: RepoProject,
  row: Pick<Worktree, 'branch'>,
  repoDir: string,
  given: string,
): Promise<void> => {
  if (!isBranchName(given)) throw branchRefusal('The base branch', given);
  if (given === row.branch) {
    throw new WorktreeError(
      `The base branch cannot be ${given}: that is this worktree's own branch. Name the branch to bring in, such as the default branch.`,
    );
  }
  if (project.github !== null) return;
  const only = await repoGit.localDefault(repoDir);
  if (only !== null && given !== only) {
    throw new WorktreeError(
      `The base branch ${given} cannot be used: in a project with no GitHub repository the only base is the default branch ${only}, where git_merge lands the work; leave base out or name ${only}.`,
    );
  }
};

/*
 * The ref to merge, read after the fetch. A named branch that is not there is refused naming it.
 * A recorded base that is not there was deleted after its pull request was merged (the fetch
 * prunes), and the refusal says to name the branch to bring in: nothing falls back to another.
 */
export const syncRefOf = async (
  project: RepoProject,
  repoDir: string,
  target: string,
  named: boolean,
): Promise<string> => {
  const ref = await baseRefOf(project, target);
  if ((await repoGit.tipOf(repoDir, ref)) !== null) return ref;
  const where = project.github === null ? "in the hub's repository" : 'on GitHub';
  throw new WorktreeError(
    named
      ? `The branch ${target} does not exist ${where}, so there is nothing to bring in.`
      : `Your base branch ${target} no longer exists ${where}: it was probably deleted after its pull request was merged. Call git_sync with base set to the branch to bring in (usually the default branch, such as main); that branch then becomes your base.`,
  );
};
