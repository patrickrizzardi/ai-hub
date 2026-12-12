import type { ListedPull } from '../pullList/githubPulls';
import { readPull } from '../worktrees/github';
import {
  pendingMergePullNumbers,
  pendingMergeRequests,
  withdrawMergeRequests,
} from './mergeRequests';

interface EndedPullProject {
  userId: number;
  id: number;
  slug: string;
}

const PROBE_AGAIN_AFTER_MS = 10 * 60_000;

const lastProbedAt = new Map<string, number>();

interface EndedPullsPass {
  project: EndedPullProject;
  token: string;
  now: Date;
}

export const withdrawForEndedPulls = async (
  { project, token, now }: EndedPullsPass,
  openPulls: ReadonlyArray<Pick<ListedPull, 'number'>>,
  onFailure: (prNumber: number, error: unknown) => void,
): Promise<void> => {
  const open = new Set(openPulls.map(({ number }) => number));
  const asked = await pendingMergePullNumbers(project.userId, project.id);
  for (const prNumber of asked.filter((number) => !open.has(number))) {
    const key = `${project.id}:${prNumber}`;
    const probedAt = lastProbedAt.get(key);
    if (probedAt !== undefined && now.getTime() - probedAt < PROBE_AGAIN_AFTER_MS) continue;
    try {
      const pull = await readPull(token, project.slug, prNumber);
      if (pull.state !== 'closed') {
        lastProbedAt.set(key, now.getTime());
        continue;
      }
      const how = pull.merged ? 'merged' : 'closed';
      const pending = await pendingMergeRequests(project.userId, project.id, prNumber);
      await withdrawMergeRequests(
        project.userId,
        pending.map(({ id }) => id),
        `Pull request #${prNumber} was ${how} on GitHub, so nothing here needs your decision.`,
      );
    } catch (error) {
      lastProbedAt.set(key, now.getTime());
      onFailure(prNumber, error);
    }
  }
};
