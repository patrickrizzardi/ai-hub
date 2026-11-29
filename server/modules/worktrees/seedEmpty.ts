import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoGit } from '../git/repoGit';
import type { Identity } from '../git/repoGit';
import { UNPUBLISHED_REF } from '../git/hubRepo';
import { repoPath } from './paths';
import type { RepoProject } from './project';

/*
 * A project made from a GitHub repository that has no commit at all has no branch for a worktree to
 * start from. It is given the start a project made with no GitHub repository gets (projects.ts
 * makeCheckout): one empty commit by the hub on main in the hub's repository, which becomes the
 * default branch. The repository is then marked unpublished (git/hubRepo.ts UNPUBLISHED_REF), the
 * state projects/attach.ts leaves a project attached to an empty repository in, so every read from
 * here on is the one that path has (worktrees/project.ts unpublishedDefault): worktrees start from
 * the hub's main, and the first approved git_push publishes it as the repository's first branch
 * (worktrees/gated.ts publishDefault), never forced. It is also marked seeded (git/hubRepo.ts
 * SEEDED_REF): should GitHub gain history of its own first (the owner's README, a push from
 * elsewhere), the project follows GitHub and the start is dropped, never kept over GitHub's history.
 *
 * seedEmptyRepo runs after a fetch, and its caller holds the project's lock or is the only one
 * working on the project (a clone in progress). It does nothing, and answers false, unless GitHub
 * had no branch at that fetch, the repository is not marked yet and main has no commit: a
 * repository with any branch, or with work of its own, is never touched.
 */

const SEEDED_BRANCH = 'main';

export const seedEmptyRepo = async (
  project: Pick<RepoProject, 'id'>,
  by: Identity,
): Promise<boolean> => {
  const repoDir = repoPath(project.id);
  if ((await repoGit.refsUnder(repoDir, 'refs/remotes/origin/')).size > 0) return false;
  if ((await repoGit.tipOf(repoDir, UNPUBLISHED_REF)) !== null) return false;
  if ((await repoGit.tipOf(repoDir, `refs/heads/${SEEDED_BRANCH}`)) !== null) return false;
  // the commit of an empty folder: no tree to record, so the repository holds nothing but the start
  const nothing = await mkdtemp(join(tmpdir(), 'hub-seed-'));
  try {
    const tip = await repoGit.commitFolder(repoDir, {
      folder: nothing,
      branch: SEEDED_BRANCH,
      by,
      message: 'Start the project',
    });
    await repoGit.setLocalDefault(repoDir, SEEDED_BRANCH);
    await repoGit.markSeeded(repoDir, tip);
    await repoGit.markUnpublished(repoDir, tip);
  } finally {
    await rm(nothing, { recursive: true, force: true });
  }
  return true;
};
