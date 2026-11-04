import type Worktree from '../../database/models/Worktree';
import { repoGit } from '../git/repoGit';
import { ownPull } from './github';
import type { PullSummary } from './github';
import { repoPath } from './paths';

/*
 * The pull request of one worktree. A branch name can be reused: a new worktree on `fix-login` must
 * not take the pull request an earlier `fix-login` left behind, merged by a merge commit, a squash
 * or a rebase, or the reconcile pass would remove it as merged and pr_merge would call it merged
 * already. So a pull request GitHub finds for the branch is this worktree's when pr_create (or an
 * earlier match) recorded it on this row, and otherwise:
 *   - a closed or merged one only when GitHub made it after this row was made. Its head being in the
 *     branch proves nothing: an old head merged into the base reaches the branch through git_sync.
 *   - an open one (work resumed on a branch whose pull request is still open) when its head is a
 *     commit this worktree made or pushed: one the hub's repository has, in the branch (locally or
 *     on GitHub), and not the commit the worktree started from (startSha) or anything before it.
 *     A row with no startSha, from a create cut short, takes none it did not record.
 */
export const pullOfWorktree = async (
  token: string,
  slug: string,
  row: Worktree,
): Promise<PullSummary | null> => {
  const pull = await ownPull(token, slug, row.branch, row.prNumber);
  if (pull === null) return null;
  if (row.prNumber === pull.number) return pull;
  if (pull.state === 'closed' || pull.merged) return madeAfter(pull, row) ? pull : null;
  return (await headIsOwnWork(pull, row)) ? pull : null;
};

const madeAfter = (pull: PullSummary, row: Worktree): boolean => {
  const made = Date.parse(pull.createdAt);
  return !Number.isNaN(made) && made > row.createdAt.getTime();
};

const headIsOwnWork = async (pull: PullSummary, row: Worktree): Promise<boolean> => {
  if (row.startSha === null || pull.headSha === '') return false;
  const repoDir = repoPath(row.projectId);
  if ((await repoGit.tipOf(repoDir, pull.headSha)) === null) return false;
  if (await repoGit.isAncestor(repoDir, pull.headSha, row.startSha)) return false;
  for (const ref of [`refs/heads/${row.branch}`, `refs/remotes/origin/${row.branch}`]) {
    if (await repoGit.isAncestor(repoDir, pull.headSha, ref)) return true;
  }
  return false;
};
