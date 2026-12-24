import { mkdir, readdir } from 'node:fs/promises';
import { repoGit } from '../git/repoGit';
import { REMOTE_HEAD } from '../git/hubRepo';
import { hasPath, hasRepo } from '../git/repoGitRun';
import { isWorkspacePath } from '../projects/workspace';
import { defaultBranchRefreshed } from './defaultBranchEvents';
import { repoPath } from './paths';
import { unpublishedDefault } from './project';
import type { RepoProject } from './project';

/*
 * A project's shared folder (its workspacePath, PROJECTS_ROOT/<uuid>), once the project is on the
 * hub's layout (hubCheckout, migration 74): the hub's checkout of the project's default branch, made
 * from the hub repository (WORKTREES_ROOT/.repos/<id>.git) as a worktree with a detached HEAD
 * (git/hubRepo.ts). Every session with no worktree of its own runs there with the folder and the
 * repository mounted read-only (claude/confine.ts), so it can read the files and run git log,
 * status and diff, and can write nothing; writing takes a worktree (worktree_create).
 *
 * The default branch is GitHub's (refs/remotes/origin/HEAD, as last fetched) for a project on
 * GitHub, and the hub repository's own HEAD for one without, or for a project given a GitHub
 * repository that has not had the hub's default branch published to it yet (project.ts
 * unpublishedDefault), whatever GitHub has gained meanwhile. refreshShared moves the checkout to
 * that branch's tip, or makes it when it is not there yet; it runs under the project's lock
 * (worktrees/lock.ts), after every fetch the hub makes of the project (fetch.ts fetchRepo), after a
 * merge into the default branch of a project with no GitHub repository (gated.ts), when a project is
 * made, and for every project at the hub's start (refreshAllShared, main.ts). A project not on the
 * layout yet is left alone: its folder is whatever an agent left there, and only the conversion
 * step turns it over (projects/convert.ts).
 *
 * Every refresh ends by telling the listeners of defaultBranchEvents.ts, which is how work that reacts to
 * a commit landing on the default branch (board file triggers, live work's base) hears of it.
 *
 * Every refresh is followed by the hook set with afterRefresh: the rules sync (rulesSync/trigger.ts),
 * a registry rather than an import because the sync files board cards, which read this module. The
 * hook answers true when it moved the default branch (a project with no GitHub repository), after
 * which the folder follows.
 *
 * The hub runs git only on the hub repository and the checkout's metadata inside it, never on a
 * `.git` an agent could have written: the folder's own `.git` is a file git wrote and nobody reads,
 * since every run names the metadata outright (GIT_DIR, repoGitRun.ts).
 */

// The ref the default branch is read from in the hub repository.
export const defaultRefOf = (onGithub: boolean): string => (onGithub ? REMOTE_HEAD : 'HEAD');

// The commit the project's default branch is on in the hub repository, or null when there is none
// (no repository yet, an empty GitHub repository, a default branch never learned).
export const defaultTip = async (projectId: number, onGithub: boolean): Promise<string | null> => {
  const repoDir = repoPath(projectId);
  if (!(await hasRepo(repoDir))) return null;
  return repoGit.tipOf(repoDir, defaultRefOf(onGithub));
};

// The repository the sandbox mounts read-only beside the shared folder, so git works in it; null
// for a folder that is not the hub's checkout (a project not converted yet, or a checkout missing).
export const sharedGitDir = async (
  project: Pick<RepoProject, 'id' | 'hubCheckout' | 'workspacePath'>,
): Promise<string | null> => {
  const { workspacePath } = project;
  if (!project.hubCheckout || workspacePath === null || !isWorkspacePath(workspacePath)) {
    return null;
  }
  const repoDir = repoPath(project.id);
  if (!(await hasRepo(repoDir))) return null;
  return (await repoGit.isCheckedOut(repoDir, workspacePath)) ? repoDir : null;
};

const isEmptyOrMissing = async (path: string): Promise<boolean> =>
  readdir(path).then(
    (names) => names.length === 0,
    (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT',
  );

/*
 * Moves the shared folder to the default branch's tip, making the checkout when there is none (an
 * empty or missing folder); with no tip yet it leaves an empty folder. Its caller holds the
 * project's lock. syncShared throws what goes wrong (a project being made fails with it);
 * refreshShared, for every refresh after some other git work, logs it instead and leaves the folder
 * as it was, so the work it follows (a fetch, a merge) still answers as it did.
 */
export const syncShared = async (project: RepoProject): Promise<void> => {
  const { workspacePath } = project;
  if (!project.hubCheckout || workspacePath === null || !isWorkspacePath(workspacePath)) return;
  const repoDir = repoPath(project.id);
  // a project not published to GitHub yet stays on the hub's own default branch (project.ts)
  const held = await unpublishedDefault(project);
  const tip =
    held === null
      ? await defaultTip(project.id, project.github !== null)
      : await repoGit.tipOf(repoDir, `refs/heads/${held.branch}`);
  if (tip === null) {
    await mkdir(workspacePath, { recursive: true });
    return;
  }
  if (await repoGit.isCheckedOut(repoDir, workspacePath)) {
    if (await hasPath(workspacePath)) {
      if ((await repoGit.checkoutTip(repoDir, workspacePath)) !== tip) {
        await repoGit.checkoutDetached(repoDir, workspacePath, tip);
      }
      return;
    }
    await repoGit.pruneWorktrees(repoDir);
  }
  if (!(await isEmptyOrMissing(workspacePath))) {
    throw new Error(
      `The shared folder of project ${project.id} holds files but is not the hub's checkout`,
    );
  }
  await repoGit.addDetached(repoDir, workspacePath, tip);
};

type AfterRefresh = (project: RepoProject) => Promise<boolean>;

let afterRefreshHook: AfterRefresh | null = null;

// Sets the one hook that runs after every refresh (the app does this once, as it starts).
export const afterRefresh = (hook: AfterRefresh): void => {
  afterRefreshHook = hook;
};

export const refreshShared = async (project: RepoProject): Promise<void> => {
  try {
    await syncShared(project);
  } catch (error) {
    console.error(`Refreshing the shared folder of project ${project.id} failed`, error);
  }
  // a hook that committed to the default branch has moved it again
  try {
    if ((await afterRefreshHook?.(project)) === true) await syncShared(project);
  } catch (error) {
    console.error(
      `Refreshing the shared folder of project ${project.id} after a rules sync failed`,
      error,
    );
  }
  defaultBranchRefreshed({ projectId: project.id, userId: project.userId });
};
