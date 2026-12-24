import { asBackground } from '../github';
import { coalesceSoon } from '../githubEvents';
import { publishPullNumbers } from './publish';
import { storedPullsAtHead, writeCiAtHead } from './store';
import type { CiCounts } from './store';

interface CiSnapshot {
  checks: ReadonlyArray<{ name: string; verdict: 'pass' | 'fail' | 'pending' | 'skipped' }>;
  running: number;
}

export type ReadCiSnapshot = (headSha: string) => Promise<CiSnapshot>;

const ciCountsOf = (snapshot: CiSnapshot): CiCounts => {
  const count = (verdict: CiSnapshot['checks'][number]['verdict']): number =>
    snapshot.checks.filter((check) => check.verdict === verdict).length;
  const failed = count('fail');
  const pending = count('pending');
  const status = ((): CiCounts['status'] => {
    if (snapshot.checks.length === 0 && snapshot.running === 0) return 'none';
    if (pending > 0 || snapshot.running > 0) return 'pending';
    return failed > 0 ? 'fail' : 'pass';
  })();
  return {
    status,
    passed: count('pass'),
    failed,
    pending,
    skipped: count('skipped'),
    failedChecks: snapshot.checks
      .filter((check) => check.verdict === 'fail')
      .map(({ name }) => name),
  };
};

export const refreshCiAtHead = async (
  userId: number,
  projectId: number,
  headSha: string,
  readCiSnapshot: ReadCiSnapshot,
): Promise<CiCounts | null> => {
  if ((await storedPullsAtHead(userId, projectId, headSha)).length === 0) return null;
  const snapshot = await asBackground('githubPullSync', async () => readCiSnapshot(headSha));
  const counts = ciCountsOf(snapshot);
  await publishPullNumbers(
    userId,
    projectId,
    await writeCiAtHead(userId, projectId, headSha, counts),
  );
  return counts;
};

export type AfterCiRefresh = (ci: CiCounts) => Promise<void>;

const DEBOUNCE_MS = 2_000;

export const refreshCiAtHeadSoon = (target: {
  userId: number;
  projectId: number;
  headSha: string;
  readCiSnapshot: ReadCiSnapshot;
  after?: AfterCiRefresh;
}): void => {
  coalesceSoon(`ci:${target.projectId}:${target.headSha}`, DEBOUNCE_MS, async () => {
    const counts = await refreshCiAtHead(
      target.userId,
      target.projectId,
      target.headSha,
      target.readCiSnapshot,
    );
    if (counts !== null) await target.after?.(counts);
  });
};
