import Project from '../../database/models/Project';
import { onProjectRuleWrite } from '../library/ruleWrites';
import { fetchRepo } from '../worktrees/fetch';
import { shownText } from '../worktrees/errors';
import { withProjectLock } from '../worktrees/lock';
import { asGithub, gitTokenOf, repoProjectFrom } from '../worktrees/project';
import { afterRefresh, refreshShared } from '../worktrees/shared';
import { forgetRulesSyncFailures, recordFailedPass, rulesSyncRetriesDue } from './passOutcome';
import { insideSyncPass, syncProjectRules } from './sync';

/*
 * The background sync after a project rule is written (library/ruleWrites.ts): the save's own
 * answer never waits on it and never fails from it. A project on GitHub is fetched first (so the
 * pass judges the default branch as it is now, not as it was last fetched), which runs the pass
 * through refreshShared; a project with no GitHub repository is refreshed, which does the same. A
 * request for a project that already has one waiting is dropped: the waiting pass reads everything
 * when it runs. What fails here (no token, GitHub unreachable) is logged and counted as a failed pass
 * (passOutcome.ts), and the next fetch's pass retries.
 */

const waiting = new Set<number>();

const syncAfterWrite = async (userId: number, projectId: number): Promise<void> => {
  const row = await Project.findOne({ where: { id: projectId, userId } });
  if (row === null || !row.hubCheckout || row.status !== 'ready') {
    forgetRulesSyncFailures(projectId);
    return;
  }
  const project = repoProjectFrom(row);
  if (project.github === null) {
    await refreshShared(project);
    return;
  }
  await fetchRepo(asGithub(project), await gitTokenOf(userId));
};

/*
 * Runs a pass for the project now, as a rule write's background pass does (the caller holds the
 * project's lock): a project on GitHub is fetched first, which runs the pass. Throws what the fetch
 * throws (no token, GitHub unreachable).
 */
export const syncProjectNow = syncAfterWrite;

const syncUnderLock = async (
  userId: number,
  projectId: number,
  beforeSync: () => void = () => undefined,
): Promise<void> =>
  withProjectLock(projectId, async () => {
    beforeSync();
    await syncAfterWrite(userId, projectId);
  }).catch(async (error: unknown) => {
    console.warn(
      `Rules sync of project ${projectId} failed to run (${shownText(error) ?? 'unexpected error'})`,
    );
    if (shownText(error) === null) console.error(error);
    await recordFailedPass(userId, projectId, {
      why: shownText(error) ?? 'unexpected error',
      report: true,
    });
  });

export const requestRulesSync = (userId: number, projectId: number): void => {
  if (insideSyncPass() || waiting.has(projectId)) return;
  waiting.add(projectId);
  syncUnderLock(userId, projectId, () => waiting.delete(projectId)).catch((error: unknown) => {
    console.error(`Rules sync of project ${projectId} could not record its failure`, error);
  });
};

/*
 * Runs a pass again for every project whose last pass failed and that no pass has run for since
 * `since` (the start of the reconcile pass that calls this, which runs a pass for each project on
 * GitHub itself). A project with no GitHub repository gets no other periodic pass. Never rejects.
 */
export const retryFailedRulesSyncs = async (since: number): Promise<void> => {
  await Promise.all(
    rulesSyncRetriesDue(since).map(async ({ userId, projectId }) =>
      syncUnderLock(userId, projectId),
    ),
  );
};

// Registers the sync with the library's project rule writes and with every refresh of a shared folder
// (the app does this once, as it starts).
export const watchProjectRules = (): void => {
  onProjectRuleWrite(requestRulesSync);
  afterRefresh(syncProjectRules);
};
