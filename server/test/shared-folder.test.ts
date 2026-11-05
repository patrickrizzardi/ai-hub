import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitFiles, commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * A project's shared folder and the reads of its hub repository (worktrees/shared.ts, fetch.ts,
 * git/hubRepo.ts), on real repositories: GitHub stood in for by the harness's fixture directory.
 *
 * High tier: agents with no worktree read the project only through this folder, so a folder left
 * on an old default branch is wrong data handed to every one of them; and the board's file
 * triggers fire from changedPaths, whose arguments come from database rows and commits anyone can
 * write.
 */

let h: Harness;
let user = 0;

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
  await h.newGitToken(user);
});

afterAll(async () => {
  await h.stop();
});

describe('the shared folder follows GitHub', () => {
  // Bug caught: a converted GitHub project with no worktree never fetched by the reconcile pass, so a
  // pull request merged on GitHub's web page leaves every session reading the old default branch
  // until the hub restarts.
  test('a commit on GitHub’s default branch reaches the shared folder at the next reconcile pass', async () => {
    const { default: Project } = await import('../database/models/Project');
    const { newWorkspacePath } = await import('../modules/projects/workspace');
    const { fetchProject } = await import('../modules/worktrees/fetch');
    const { reconcileAll } = await import('../modules/worktrees/reconcile');
    const name = `shared${crypto.randomUUID().slice(0, 8)}`;
    await h.fixtureRepo('acme', name);
    const project = await Project.create({
      userId: user,
      name,
      githubUrl: `https://github.com/acme/${name}`,
      workspacePath: newWorkspacePath(),
      hubCheckout: true,
    });
    const workspace = project.workspacePath ?? '';
    // its hub repository, as making or converting the project leaves it
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath, reposRoot } = await import('../modules/worktrees/paths');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(reposRoot(), { recursive: true });
    await repoGit.ensureRepo(repoPath(project.id));
    expect(await fetchProject(user, project.id)).toBe(true);
    expect((await readdir(workspace)).toSorted()).toEqual(['.git', 'README.md']);
    await commitFiles(join(h.fixtureRoot, 'acme', `${name}.git`), { 'merged.txt': 'merged\n' });
    const start = Date.now();
    try {
      // past the pass's once-a-minute limit since the fetch above
      setSystemTime(new Date(start + 61_000));
      await reconcileAll();
    } finally {
      setSystemTime();
    }
    expect(await readFile(join(workspace, 'merged.txt'), 'utf8')).toBe('merged\n');
  });
});

describe("reads of a project's hub repository", () => {
  // Bug caught: a file trigger set on a default branch with no commit (its since is the empty tree)
  // never firing on the first commit, a path shaped like an option (--output=x) read as one, or a
  // project whose default branch was never learned answered with some other branch's tip.
  test('changedPaths from the empty tree lists every path, option-shaped ones as paths', async () => {
    const { EMPTY_TREE_SHA } = await import('../modules/git/git');
    const { repoGit } = await import('../modules/git/repoGit');
    const { defaultTip } = await import('../modules/worktrees/shared');
    const { repoPath } = await import('../modules/worktrees/paths');
    const project = await h.newHubProject(user, 'Reads');
    const repo = repoPath(project.id);
    await commitToBranch(repo, 'main', { '--output=x': 'x', 'sub/b.txt': 'b' });
    const tip = (await defaultTip(project.id, false)) ?? '';
    expect(await repoGit.changedPaths(repo, EMPTY_TREE_SHA, tip)).toEqual({
      paths: ['--output=x', 'sub/b.txt'],
      complete: true,
    });
    expect(await readdir(repo)).not.toContain('x');
    // the same repository read as a GitHub project's: no default branch learned, so none
    expect(await defaultTip(project.id, true)).toBeNull();
  });
});
