import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

const convertedGithubProject = async (): Promise<{
  projectId: number;
  workspace: string;
  fixtureDir: string;
}> => {
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const { repoGit } = await import('../modules/git/repoGit');
  const { repoPath, reposRoot } = await import('../modules/worktrees/paths');
  const { mkdir } = await import('node:fs/promises');
  const name = `shared${crypto.randomUUID().slice(0, 8)}`;
  await h.fixtureRepo('acme', name);
  const project = await Project.create({
    userId: user,
    name,
    githubUrl: `https://github.com/acme/${name}`,
    workspacePath: newWorkspacePath(),
    hubCheckout: true,
  });
  await mkdir(reposRoot(), { recursive: true });
  await repoGit.ensureRepo(repoPath(project.id));
  return {
    projectId: project.id,
    workspace: project.workspacePath ?? '',
    fixtureDir: join(h.fixtureRoot, 'acme', `${name}.git`),
  };
};

describe('a refresh that meets trouble still finishes what it can', () => {
  // Bug caught: an ls-remote that failed after a good fetch failed the whole fetch, so the
  // reconcile pass counted a freshly fetched project as unfetched and left its shared folder on the
  // old commit.
  test('High: a failed default-branch lookup after a good fetch still fetches and moves the folder', async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const { fetchProject } = await import('../modules/worktrees/fetch');
    const { projectId, workspace, fixtureDir } = await convertedGithubProject();
    expect(await fetchProject(user, projectId)).toBe(true);
    await commitFiles(fixtureDir, { 'later.txt': 'later\n' });
    const lookup = spyOn(repoGit, 'learnRemoteHead').mockImplementationOnce(async () => {
      throw new Error('ls-remote of acme/x failed');
    });
    try {
      expect(await fetchProject(user, projectId)).toBe(true);
    } finally {
      lookup.mockRestore();
    }
    expect(await readFile(join(workspace, 'later.txt'), 'utf8')).toBe('later\n');
  });

  // Bug caught: a shared folder deleted on disk while git still registered its checkout failed
  // every refresh on the missing folder and stayed gone until someone fixed it by hand.
  test('High: a shared folder deleted on disk is checked out again by the next refresh', async () => {
    const { fetchProject } = await import('../modules/worktrees/fetch');
    const { projectId, workspace } = await convertedGithubProject();
    expect(await fetchProject(user, projectId)).toBe(true);
    await rm(workspace, { recursive: true, force: true });
    expect(await fetchProject(user, projectId)).toBe(true);
    expect((await readdir(workspace)).toSorted()).toEqual(['.git', 'README.md']);
    expect(await readFile(join(workspace, 'README.md'), 'utf8')).not.toBe('');
  });
});

describe('a fetch with no age limit', () => {
  // Bug caught: a fetch under a millisecond old read as fresh with maxAgeMs 0, so "always fetch"
  // skipped the fetch and the shared folder stayed on the old commit.
  test('fetches every time, even when the clock has not moved since the last fetch', async () => {
    const { fetchProject } = await import('../modules/worktrees/fetch');
    const { projectId, workspace, fixtureDir } = await convertedGithubProject();
    setSystemTime(new Date());
    try {
      expect(await fetchProject(user, projectId)).toBe(true);
      await commitFiles(fixtureDir, { 'same-instant.txt': 'now\n' });
      expect(await fetchProject(user, projectId)).toBe(true);
    } finally {
      setSystemTime();
    }
    expect(await readFile(join(workspace, 'same-instant.txt'), 'utf8')).toBe('now\n');
  });
});

describe('the rest of the shared folder refresh', () => {
  const localProjectRow = async () => {
    const { default: Project } = await import('../database/models/Project');
    const { newWorkspacePath } = await import('../modules/projects/workspace');
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath, reposRoot } = await import('../modules/worktrees/paths');
    const { repoProjectOf } = await import('../modules/worktrees/project');
    const { mkdir } = await import('node:fs/promises');
    const row = await Project.create({
      userId: user,
      name: `local${crypto.randomUUID().slice(0, 8)}`,
      workspacePath: newWorkspacePath(),
      hubCheckout: true,
    });
    await mkdir(reposRoot(), { recursive: true });
    await repoGit.ensureRepo(repoPath(row.id));
    return { workspace: row.workspacePath ?? '', project: await repoProjectOf(user, row.id) };
  };

  // Bug caught: a folder holding files that are not the hub's checkout overwritten (an agent's
  // work lost), or refused silently so the project's folder stays wrong with no line saying why.
  test('High: a folder with files that is not a checkout is refused and left as it is', async () => {
    const { syncShared } = await import('../modules/worktrees/shared');
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { repoProjectOf } = await import('../modules/worktrees/project');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const made = await h.newHubProject(user, 'Not a checkout');
    await rm(made.workspacePath, { recursive: true, force: true });
    await repoGit.pruneWorktrees(repoPath(made.id));
    await mkdir(made.workspacePath);
    await writeFile(join(made.workspacePath, 'mine.txt'), 'mine\n');
    await expect(syncShared(await repoProjectOf(user, made.id))).rejects.toThrow('is not the hub');
    expect(await readdir(made.workspacePath)).toEqual(['mine.txt']);
  });

  // Bug caught: a default branch with no commit yet making the refresh fail, or leaving no folder
  // for the sessions that mount it.
  test('an empty default branch leaves an empty folder', async () => {
    const { syncShared } = await import('../modules/worktrees/shared');
    const { project, workspace } = await localProjectRow();
    await syncShared(project);
    expect(await readdir(workspace)).toEqual([]);
  });

  // Bug caught: the start-up refresh skipping a converted local project, so a folder lost while the
  // hub was down stayed gone until the next merge.
  test('High: the start-up refresh rebuilds a converted local project’s missing folder', async () => {
    const { refreshAllShared } = await import('../modules/worktrees/fetch');
    const project = await h.newHubProject(user, 'Start up');
    await rm(project.workspacePath, { recursive: true, force: true });
    await refreshAllShared();
    expect((await readdir(project.workspacePath)).toSorted()).toContain('.git');
  });
});

describe('what a first commit of a folder leaves out', () => {
  // Bug caught: the conversion's report listing only the top-level node_modules and ignored files
  // as not kept, so a node_modules below the top, inside a folder the status collapses, and a
  // file force-added past .gitignore were dropped from the first commit without a line saying so.
  test('High: ignored files, a node_modules at any depth and a file past .gitignore are all listed, folders collapsed', async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath, reposRoot } = await import('../modules/worktrees/paths');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const project = await h.newHubProject(user, 'Left out');
    await mkdir(reposRoot(), { recursive: true });
    const folder = join(h.workspaceRoot, crypto.randomUUID());
    const files: Record<string, string> = {
      '.gitignore': 'secret.txt\n*.log\n',
      'secret.txt': 's\n',
      'run.log': 'l\n',
      'pkg/keep.txt': 'k\n',
      'pkg/node_modules/dep.js': 'd\n',
      'node_modules/top.js': 't\n',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFile(join(folder, path), content);
    }
    const leftOut = await repoGit.folderLeftOut(repoPath(project.id), {
      folder,
      exclude: ['node_modules/'],
    });
    expect(leftOut.toSorted()).toEqual([
      'node_modules/',
      'pkg/node_modules/',
      'run.log',
      'secret.txt',
    ]);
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
