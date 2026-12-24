import Project from '../../database/models/Project';
import { backupInterval } from '../githubEvents';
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
    // before the fetch, so an agent's `git ls-remote origin` works even when the fetch fails
    await repoGit.setOriginUrl(repoDir, project.github.slug);
    await repoGit.fetch(repoDir, project.github.slug, token);
    // the default branch matters only to the shared folder, which only a converted project has
    if (project.hubCheckout) {
      await repoGit.learnRemoteHead(repoDir, project.github.slug, token).catch((error: unknown) => {
        console.warn(
          `Reading the default branch of project ${project.id} from GitHub failed after a good fetch; the shared folder stays on the default branch as last learned (${shownText(error) ?? 'unexpected error'})`,
        );
        if (shownText(error) === null) console.error(error);
      });
    }
  }
  await refreshShared(project);
};

const lastFetched = new Map<number, number>();
// how old the last fetch of a project whose webhook is verified may be: a push delivery fetches it
// (githubWebhook), so this is only the backup for a lost one
const VERIFIED_FRESH_MS = 30 * 60_000;

export const fetchHeld = async (
  userId: number,
  projectId: number,
  maxAgeMs = 0,
): Promise<boolean> => {
  const at = lastFetched.get(projectId);
  const freshMs =
    maxAgeMs > 0
      ? backupInterval(projectId, { verifiedMs: Math.max(VERIFIED_FRESH_MS, maxAgeMs), unverifiedMs: maxAgeMs })
      : 0;
  if (at !== undefined && freshMs > 0 && Date.now() - at <= freshMs) return true;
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
 * Every project on the hub's layout, one at a time: a project on GitHub fetched with its owner's
 * token (at most once per `maxAgeMs`; fetchRepo moves its shared folder to the default branch as
 * fetched), and, with `local`, one with no GitHub repository refreshed from its hub repository.
 * The hub's start runs it whole, so a folder made or moved while the hub was down is right before
 * agents read it again; the reconcile pass runs it for the GitHub projects every few minutes, so a
 * pull request merged on GitHub reaches the shared folder without any worktree in the project. A
 * project whose owner has no token, or whose fetch fails, keeps its folder at the last fetch
 * (fetchHeld logs why). Never rejects: each project is logged on its own.
 */
export const refreshAllShared = async ({
  maxAgeMs = 0,
  local = true,
}: { maxAgeMs?: number; local?: boolean } = {}): Promise<void> => {
  const projects = await Project.findAll({ where: { hubCheckout: true, status: 'ready' } });
  for (const row of projects) {
    try {
      if (row.githubUrl !== null) {
        await fetchProject(row.userId, row.id, maxAgeMs);
      } else if (local) {
        await withProjectLock(row.id, async () =>
          refreshShared(await repoProjectOf(row.userId, row.id)),
        );
      }
    } catch (error) {
      console.warn(
        `Refreshing project ${row.id} failed (${shownText(error) ?? 'unexpected error'})`,
      );
      if (shownText(error) === null) console.error(error);
    }
  }
};
