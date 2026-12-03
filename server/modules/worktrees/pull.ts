import type Worktree from '../../database/models/Worktree';
import { ownPull, pullsOfHead, recordedPull } from './github';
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
  return pull === null ? null : ownedBy(row, pull);
};

// The pull request as this worktree's own, or null when it is a leftover of an earlier use of the
// branch name (the rules above).
const ownedBy = (
  row: Pick<Worktree, 'prNumber' | 'createdAt'>,
  pull: PullSummary,
): PullSummary | null => {
  if (row.prNumber === pull.number) return pull;
  const closedOrMerged = pull.state === 'closed' || pull.merged;
  return closedOrMerged && !madeAfter(pull, row) ? null : pull;
};

const madeAfter = (pull: PullSummary, row: Pick<Worktree, 'createdAt'>): boolean => {
  const made = Date.parse(pull.createdAt);
  return !Number.isNaN(made) && made > row.createdAt.getTime();
};

/*
 * The pull request of a branch no worktree is asked about (a tool's `branch` field): what GitHub
 * has with that branch as its head in the project's repository, an open one first, else the newest.
 * No worktree row decides which is "its own", so a closed or merged one of an earlier use of the
 * name can be the answer when no open one exists; the caller names the branch, and GitHub refuses a
 * change it does not allow. One request, found by the head branch alone: whoever opened the pull
 * request, whichever session or worktree.
 */
export const pullOfBranch = async (
  token: string,
  slug: string,
  branch: string,
): Promise<PullSummary | null> => ownPull(token, slug, branch, null);

/*
 * What picking one pull request of a head branch can come to. A branch may have one open pull
 * request per base branch, so "its pull request" is a choice, and a choice never falls to a guess.
 */
export type PullPick =
  | { kind: 'found'; pull: PullSummary }
  | { kind: 'none' }
  // several open pull requests, no base named
  | { kind: 'ambiguous'; open: Array<PullSummary> }
  // a base named that has no open pull request from the branch
  | { kind: 'noOpenInto'; base: string; open: Array<PullSummary> };

/*
 * The one pull request of a branch that a tool acts on (worktree row given: the session's own
 * worktree's branch, with the ownership rules of pullOfWorktree; null: a branch only named, as
 * pullOfBranch). With `base`, the open pull request from the branch into it. With none: the
 * branch's only open pull request, whatever its base; with several open it is ambiguous and
 * nothing is picked; with none open it is the newest closed or merged one (the recorded one
 * first), as pullOfWorktree and pullOfBranch find it. Two GitHub requests at most: the list, and
 * a read of the worktree's recorded pull request.
 */
export const pickPull = async (
  token: string,
  slug: string,
  target: { branch: string; row: Pick<Worktree, 'prNumber' | 'createdAt'> | null },
  base: string | undefined,
): Promise<PullPick> => {
  const { branch, row } = target;
  const pulls = await pullsOfHead(token, slug, branch);
  // The recorded pull request counts as listed: GitHub's list can lag behind a pull request just
  // made, and a retried pr_create must find the one its first attempt opened.
  const recorded = await recordedPull(token, slug, branch, row?.prNumber ?? null);
  const open = pulls.filter((pull) => pull.state === 'open');
  if (recorded?.state === 'open' && !open.some((pull) => pull.number === recorded.number)) {
    open.push(recorded);
  }
  if (base !== undefined) {
    const into = open.find((pull) => pull.baseRef === base);
    return into === undefined ? { kind: 'noOpenInto', base, open } : { kind: 'found', pull: into };
  }
  const [only, second] = open;
  if (only !== undefined) {
    return second === undefined ? { kind: 'found', pull: only } : { kind: 'ambiguous', open };
  }
  if (recorded !== null) return { kind: 'found', pull: recorded };
  const [newest] = pulls;
  if (newest === undefined) return { kind: 'none' };
  const own = row === null ? newest : ownedBy(row, newest);
  return own === null ? { kind: 'none' } : { kind: 'found', pull: own };
};

/*
 * Another open pull request from the same head branch than `exceptNumber`, read now; null when
 * there is none. Deleting the head branch on GitHub closes every pull request from it, so a merge
 * keeps the branch, and the worktree that holds it, while this finds one.
 */
export const siblingOpenPull = async (
  token: string,
  slug: string,
  branch: string,
  exceptNumber: number,
): Promise<PullSummary | null> =>
  (await pullsOfHead(token, slug, branch)).find(
    (pull) => pull.state === 'open' && pull.number !== exceptNumber,
  ) ?? null;
