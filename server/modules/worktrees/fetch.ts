import Project from '../../database/models/Project';
import { repoGit } from '../git/repoGit';
import { shownText } from './errors';
import { withProjectLock } from './lock';
import { repoPath } from './paths';
import { asGithub, gitTokenOf, repoProjectOf } from './project';
import type { RepoProject } from './project';
import { refreshShared } from './shared';

/*
 * Fetching a project's hub repository from GitHub, and what follows every fetch: the project's
 * shared folder moved to the default branch as fetched (shared.ts). fetchRepo is the one way the
 * hub fetches a project's repository; its caller holds the project's lock. For a project with no
 * GitHub repository there is nothing to fetch, and it only refreshes the shared folder.
 *
 * fetchHeld and fetchProject are for what judges whether work is safe: a removal right before it
 * deletes, and the reconcile pass. fetchHeld runs inside the project's lock, which its caller holds;
 * fetchProject takes the lock itself. Each answers whether the repository is fresh: fetched now, or
 * within `maxAgeMs` (the reconcile pass's 60 s, so a run's end does not fetch the whole project
 * every time); a project with no GitHub repository is always fresh, its hub repository being where
 * its work lives. A missing token or a failed fetch answers false and is logged; the caller then
 * treats GitHub's side as unknown.
 */

export const fetchRepo = async (project: RepoProject, token: string | null): Promise<void> => {
  if (project.github !== null) {
    if (token === null) throw new Error('A fetch from GitHub needs the token');
    const repoDir = repoPath(project.id);
    await repoGit.fetch(repoDir, project.github.slug, token);
    // the default branch matters only to the shared folder, which only a converted project has
    if (project.hubCheckout) await repoGit.learnRemoteHead(repoDir, project.github.slug, token);
  }
  await refreshShared(project);
};

const lastFetched = new Map<number, number>();

export const fetchHeld = async (
  userId: number,
  projectId: number,
  maxAgeMs = 0,
): Promise<boolean> => {
  const at = lastFetched.get(projectId);
  if (at !== undefined && Date.now() - at <= maxAgeMs) return true;
  try {
    const project = await repoProjectOf(userId, projectId);
    if (project.github === null) return true;
    const token = await gitTokenOf(userId);
    await fetchRepo(asGithub(project), token);
    lastFetched.set(projectId, Date.now());
    return true;
  } catch (error) {
    console.warn(
      `Fetching project ${projectId} failed (${shownText(error) ?? 'unexpected error'})`,
    );
    if (shownText(error) === null) console.error(error);
    return false;
  }
};

export const fetchProject = async (
  userId: number,
  projectId: number,
  maxAgeMs = 0,
): Promise<boolean> =>
  withProjectLock(projectId, async () => fetchHeld(userId, projectId, maxAgeMs));

/*
 * At the hub's start, every project on the hub's layout fetched (on GitHub, with its owner's
 * token) and its shared folder moved to the default branch, one project at a time, so a folder
 * made or moved while the hub was down is right before agents read it again. A project whose owner
 * has no token keeps its folder at the last fetch. Never rejects: each project is logged on its own.
 */
export const refreshAllShared = async (): Promise<void> => {
  const projects = await Project.findAll({ where: { hubCheckout: true, status: 'ready' } });
  for (const row of projects) {
    try {
      await withProjectLock(row.id, async () => {
        const project = await repoProjectOf(row.userId, row.id);
        const token =
          project.github === null ? null : await gitTokenOf(row.userId).catch(() => null);
        if (project.github !== null && token === null) {
          await refreshShared(project);
          return;
        }
        await fetchRepo(project, token);
      });
    } catch (error) {
      console.warn(
        `Refreshing project ${row.id} at start failed (${shownText(error) ?? 'unexpected error'})`,
      );
      if (shownText(error) === null) console.error(error);
    }
  }
};
