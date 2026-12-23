import type { PullRequestGiven } from '../browserDriver';
import { HubToolError } from '../claude';
import { headOfSessionWorktree } from '../worktrees';

export const pullRequestOfDrive = async (
  userId: number,
  sessionId: string,
  given: PullRequestGiven,
): Promise<PullRequestGiven> => {
  const head = await headOfSessionWorktree(userId, sessionId, given.prNumber);
  if (head === null) return given;
  const { tip, branch, openPull } = head;
  if (given.prHeadSha !== undefined && !tip.startsWith(given.prHeadSha)) {
    throw new HubToolError(
      `headSha ${given.prHeadSha} is not the commit your worktree is on (${tip}). The drive shows your worktree, so it can only prove that commit: commit what you want proved, or leave headSha out and the hub records the commit itself.`,
    );
  }
  if (openPull.kind === 'unchecked') return { prHeadSha: tip, ...pullNumberOf(given.prNumber) };
  if (openPull.kind === 'unread') {
    if (given.prNumber !== undefined) {
      throw new HubToolError(
        `prNumber ${given.prNumber} could not be checked against your branch's pull request: ${openPull.message}. Leave prNumber out to record the commit alone, or try again.`,
      );
    }
    console.warn(`Reading the open pull request of ${branch} for a drive failed`, openPull.message);
    return { prHeadSha: tip };
  }
  if (given.prNumber !== undefined && openPull.number !== given.prNumber) {
    throw new HubToolError(
      `prNumber ${given.prNumber} is not the open pull request of your worktree's branch ${branch}${openPull.number === null ? ', which has no open pull request' : ` (that is #${openPull.number})`}. Leave prNumber out and the hub records the right one.`,
    );
  }
  return { prHeadSha: tip, ...pullNumberOf(openPull.number ?? undefined) };
};

const pullNumberOf = (prNumber: number | undefined): Pick<PullRequestGiven, 'prNumber'> =>
  prNumber === undefined ? {} : { prNumber };
