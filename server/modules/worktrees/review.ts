import { repoGit } from '../git';
import { WorktreeError } from './errors';
import { readPull } from './github';
import type { PullSummary } from './github';

const HEAD_READ_ATTEMPTS = 2;

export const reviewBranchOf = (pullNumber: number): string => `review/pr-${pullNumber}`;

export const fetchedPullHead = async (
  repoDir: string,
  { slug, token, pullNumber }: { slug: string; token: string; pullNumber: number },
): Promise<{ pull: PullSummary; head: string }> => {
  let latest: { pull: PullSummary; head: string } | null = null;
  for (let attempt = 0; attempt < HEAD_READ_ATTEMPTS; attempt += 1) {
    const pull = await readPull(token, slug, pullNumber);
    if (pull.state !== 'open') {
      throw new WorktreeError(
        `Pull request #${pullNumber} is ${pull.merged ? 'merged' : 'closed'}: only an open pull request can be checked out for review.`,
      );
    }
    const head = await repoGit.fetchPullHead(repoDir, slug, token, pullNumber);
    latest = { pull, head };
    if (pull.headSha === head) return latest;
  }
  throw new WorktreeError(
    `Pull request #${pullNumber} moved while it was being fetched: GitHub says its head is ${latest?.pull.headSha ?? '?'} and the fetch brought ${latest?.head ?? '?'}. Ask again.`,
  );
};
