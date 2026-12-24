import { asBackground } from '../github';
import { coalesceSoon } from '../githubEvents';
import type { Snapshot } from '../sessions/hubGitCi';
import { snapshotOf } from '../sessions/hubGitCi';
import { gitTokenOf } from '../worktrees/project';
import { publishPull } from './publish';
import { storedPullsAtHead, writeCiAtHead } from './store';
import type { CiCounts } from './store';

export const ciCountsOf = (snapshot: Snapshot): CiCounts => {
  const count = (verdict: Snapshot['checks'][number]['verdict']): number =>
    snapshot.checks.filter((check) => check.verdict === verdict).length;
  const failed = count('fail');
  const pending = count('pending');
  const status = ((): CiCounts['status'] => {
    if (snapshot.checks.length === 0 && snapshot.running === 0) return 'none';
    if (pending > 0 || snapshot.running > 0) return 'pending';
    return failed > 0 ? 'fail' : 'pass';
  })();
  return { status, passed: count('pass'), failed, pending, skipped: count('skipped') };
};

export const refreshCiAtHead = async (
  userId: number,
  projectId: number,
  slug: string,
  headSha: string,
): Promise<CiCounts | null> => {
  if ((await storedPullsAtHead(userId, projectId, headSha)).length === 0) return null;
  const snapshot = await asBackground('githubPullSync', async () =>
    snapshotOf(await gitTokenOf(userId), slug, headSha),
  );
  const counts = ciCountsOf(snapshot);
  for (const changed of await writeCiAtHead(userId, projectId, headSha, counts)) {
    publishPull(userId, projectId, changed);
  }
  return counts;
};

export type AfterCiRefresh = (ci: CiCounts) => Promise<void>;

const DEBOUNCE_MS = 2_000;

// A burst of check deliveries for one head becomes one recompute (coalesceSoon), then `after`.
export const refreshCiAtHeadSoon = (target: {
  userId: number;
  projectId: number;
  slug: string;
  headSha: string;
  after?: AfterCiRefresh;
}): void => {
  coalesceSoon(`ci:${target.projectId}:${target.headSha}`, DEBOUNCE_MS, async () => {
    const counts = await refreshCiAtHead(
      target.userId,
      target.projectId,
      target.slug,
      target.headSha,
    );
    if (counts !== null) await target.after?.(counts);
  });
};
