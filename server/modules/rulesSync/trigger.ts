import Project from '../../database/models/Project';
import { onProjectRuleWrite } from '../library/ruleWrites';
import { fetchRepo } from '../worktrees/fetch';
import { shownText } from '../worktrees/errors';
import { withProjectLock } from '../worktrees/lock';
import { asGithub, gitTokenOf, repoProjectFrom } from '../worktrees/project';
import { afterRefresh, refreshShared } from '../worktrees/shared';
import { reportPublishFailure } from './conflicts';
import { insideSyncPass, syncProjectRules } from './sync';

/*
 * The background sync after a project rule is written (library/ruleWrites.ts): the save's own
 * answer never waits on it and never fails from it. A project on GitHub is fetched first (so the
 * pass judges the default branch as it is now, not as it was last fetched), which runs the pass
 * through refreshShared; a project with no GitHub repository is refreshed, which does the same. A
 * request for a project that already has one waiting is dropped: the waiting pass reads everything
 * when it runs. What fails here (no token, GitHub unreachable) is logged, and the next fetch's pass
 * retries.
 */

const waiting = new Set<number>();

const syncAfterWrite = async (userId: number, projectId: number): Promise<void> => {
  const row = await Project.findOne({ where: { id: projectId, userId } });
  if (row === null || !row.hubCheckout || row.status !== 'ready') return;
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

export const requestRulesSync = (userId: number, projectId: number): void => {
  if (insideSyncPass() || waiting.has(projectId)) return;
  waiting.add(projectId);
  withProjectLock(projectId, async () => {
    waiting.delete(projectId);
    await syncAfterWrite(userId, projectId);
  }).catch(async (error: unknown) => {
    console.warn(
      `Rules sync after a rule write in project ${projectId} failed (${shownText(error) ?? 'unexpected error'})`,
    );
    if (shownText(error) === null) console.error(error);
    return reportPublishFailure(userId, projectId, shownText(error) ?? 'unexpected error');
  });
};

// Registers the sync with the library's project rule writes and with every refresh of a shared folder
// (the app does this once, as it starts).
export const watchProjectRules = (): void => {
  onProjectRuleWrite(requestRulesSync);
  afterRefresh(syncProjectRules);
};
