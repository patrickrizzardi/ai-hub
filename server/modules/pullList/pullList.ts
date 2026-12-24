import type { ProjectPulls, PullRow, PullVerdict } from '../../../shared/validation/PullList';
import { finishedDriveCounts } from '../doorVerdict';
import { GithubError } from '../github/client';
import { projectSyncState, storedPullsForList } from '../githubPulls';
import type { StoredPullDetail } from '../githubPulls';
import { findProject } from '../projects/projects';
import { isRulesSyncHead, pathsListedIn, ruleNameOf } from '../rulesSync/syncPullRequest';
import { WorktreeError } from '../worktrees/errors';
import { repoProjectFrom } from '../worktrees/project';
import { verdictsByPull } from './store';
import type { StoredVerdictSummary } from './store';

const verdictOf = (
  stored: ReadonlyArray<StoredVerdictSummary> | undefined,
  headSha: string,
): PullVerdict | null => {
  const [newest] = stored ?? [];
  if (newest === undefined) return null;
  const current = stored?.find((row) => row.headSha === headSha);
  const chosen = current ?? newest;
  return {
    kind: chosen.verdict,
    headSha: chosen.headSha,
    computedAt: chosen.computedAt.toISOString(),
    onOlderHead: current === undefined,
  };
};

const ruleSyncOf = (pull: StoredPullDetail, slug: string): PullRow['ruleSync'] => {
  if (!isRulesSyncHead({ ref: pull.headRef, repoSlug: pull.headRepoSlug }, slug)) return null;
  const paths = pathsListedIn(pull.body);
  return {
    rules: paths.length === 0 ? null : paths.map(ruleNameOf),
    filesUrl: `https://github.com/${slug}/pull/${pull.number}/files`,
  };
};

export const failureOf = (error: unknown): string => {
  if (error instanceof GithubError || error instanceof WorktreeError) return error.message;
  throw error;
};

export const pullRowsOf = async (
  userId: number,
  projectId: number,
  slug: string,
  pulls: ReadonlyArray<StoredPullDetail>,
): Promise<Array<PullRow>> => {
  const numbers = pulls.map((pull) => pull.number);
  const [verdicts, drives] = await Promise.all([
    verdictsByPull(userId, projectId, numbers),
    finishedDriveCounts(userId, projectId, pulls),
  ]);
  return pulls.map((pull): PullRow => {
    const ruleSync = ruleSyncOf(pull, slug);
    return {
      number: pull.number,
      title: pull.title,
      state: pull.state,
      draft: pull.draft,
      updatedAt: pull.updatedAt,
      endedAt: pull.endedAt,
      headSha: pull.headSha,
      headRef: pull.headRef,
      baseRef: pull.baseRef,
      htmlUrl: pull.htmlUrl,
      ci: pull.ci,
      syncedAt: pull.syncedAt,
      proof: pull.proof,
      holdReason: pull.holdReason,
      openedBy: pull.openedBy,
      verdict: ruleSync === null ? verdictOf(verdicts.get(pull.number), pull.headSha) : null,
      driveCount: drives.get(pull.number) ?? 0,
      ruleSync,
    };
  });
};

export const projectPulls = async (userId: number, projectId: number): Promise<ProjectPulls> => {
  const project = repoProjectFrom(await findProject(userId, projectId));
  const base = { projectId: project.id, name: project.name };
  if (project.github === null) {
    return {
      ...base,
      slug: null,
      state: 'noGithub',
      error: null,
      closedTruncated: false,
      syncedAt: null,
      syncFailing: false,
      pulls: [],
    };
  }
  const { slug } = project.github;
  try {
    const sync = await projectSyncState(project.userId, project.id);
    const rows = await pullRowsOf(
      userId,
      project.id,
      slug,
      await storedPullsForList(userId, project.id),
    );
    return {
      ...base,
      slug,
      state: 'ok',
      error: null,
      closedTruncated: sync.closedTruncated,
      syncedAt: sync.syncedAt === null ? null : sync.syncedAt.toISOString(),
      syncFailing: sync.syncFailing,
      pulls: rows,
    };
  } catch (error) {
    return {
      ...base,
      slug,
      state: 'failed',
      error: failureOf(error),
      closedTruncated: false,
      syncedAt: null,
      syncFailing: false,
      pulls: [],
    };
  }
};
