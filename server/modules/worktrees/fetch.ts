import { repoGit } from '../git/repoGit';
import { shownText } from './errors';
import { withProjectLock } from './lock';
import { repoPath } from './paths';
import { gitProjectOf, gitTokenOf } from './project';

/*
 * Fetching a project's hub repository from GitHub, for what judges whether work is on GitHub: a
 * removal right before it deletes, and the reconcile pass. fetchHeld runs inside the project's
 * lock, which its caller holds; fetchProject takes the lock itself. Each answers whether the
 * repository is fresh: fetched now, or within `maxAgeMs` (the reconcile pass's 60 s, so a run's end
 * does not fetch the whole project every time). A missing token or a failed fetch answers false
 * and is logged; the caller then treats GitHub's side as unknown.
 */

const lastFetched = new Map<number, number>();

export const fetchHeld = async (
  userId: number,
  projectId: number,
  maxAgeMs = 0,
): Promise<boolean> => {
  const at = lastFetched.get(projectId);
  if (at !== undefined && Date.now() - at <= maxAgeMs) return true;
  try {
    const project = await gitProjectOf(userId, projectId);
    const token = await gitTokenOf(userId);
    await repoGit.fetch(repoPath(projectId), project.slug, token);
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
