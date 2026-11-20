import type Worktree from '../../database/models/Worktree';
import { ownPull } from './github';
import type { PullSummary } from './github';

/*
 * The pull request of one worktree. A branch name can be reused: a new worktree on `fix-login` must
 * not take the pull request an earlier `fix-login` left behind, merged by a merge commit, a squash
 * or a rebase, or the reconcile pass would remove it as merged and pr_merge would call it merged
 * already. So a pull request GitHub finds for the branch is this worktree's when pr_create (or an
 * earlier match) recorded it on this row, and otherwise:
 *   - a closed or merged one only when GitHub made it after this row was made. Its head being in the
 *     branch proves nothing: an old head merged into the base reaches the branch through git_sync.
 *   - an open one always, whoever opened it and whatever its head is. A worktree on an existing
 *     GitHub branch starts at that branch's tip, so its pull request's head can be the commit it
 *     started from. An open pull request cannot be a leftover of an earlier use of the name:
 *     deleting a branch on GitHub closes its pull request, and a worktree checks out the GitHub
 *     branch as it is.
 */
export const pullOfWorktree = async (
  token: string,
  slug: string,
  row: Pick<Worktree, 'branch' | 'prNumber' | 'createdAt'>,
): Promise<PullSummary | null> => {
  const pull = await ownPull(token, slug, row.branch, row.prNumber);
  if (pull === null) return null;
  if (row.prNumber === pull.number) return pull;
  const closedOrMerged = pull.state === 'closed' || pull.merged;
  return closedOrMerged && !madeAfter(pull, row) ? null : pull;
};

const madeAfter = (pull: PullSummary, row: Pick<Worktree, 'createdAt'>): boolean => {
  const made = Date.parse(pull.createdAt);
  return !Number.isNaN(made) && made > row.createdAt.getTime();
};
