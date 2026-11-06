import { afterAll, beforeAll, expect, test } from 'bun:test';
import { lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { git } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The owner's own git in a worktree, from the Editor's hub bar (worktrees/ownerChanges.ts): the
 * changes list, a commit of named files and a discard of exactly what the owner saw, through the
 * real HTTP layer, on a real hub repository of a real project (projects.ts saveProject) and real
 * worktrees checked out of it. High tier: a commit or a discard writes the owner's or an agent's
 * work, and a discard throws it away for good. Each worktree is fresh per test, so no test leans
 * on another's leftovers.
 */

let h: Harness;
let userId = 0;
let otherUserId = 0;
let projectId = 0;
let repoDir = '';

const BASE_FILES = {
  '.gitignore': 'ignored.log\n',
  'src/a.ts': 'one\ntwo\nthree\n',
  'src/b.ts': 'b\n',
  'keep.md': 'kept\n',
};

beforeAll(async () => {
  h = await startHarness();
  userId = await h.newUser();
  otherUserId = await h.newUser();
  projectId = (await h.newHubProject(userId, 'owner-git')).id;
  const { repoPath } = await import('../modules/worktrees/paths');
  repoDir = repoPath(projectId);
  await commitToBranch(repoDir, 'main', BASE_FILES);
});

afterAll(async () => {
  await h.stop();
});

let branches = 0;

// A live worktree of the project on a new branch from main, as worktree_create leaves one.
const freshWorktree = async (): Promise<{ id: number; path: string }> => {
  const { default: Worktree } = await import('../database/models/Worktree');
  const { newWorktreePath } = await import('../modules/worktrees/paths');
  const { repoGit } = await import('../modules/git/repoGit');
  const path = newWorktreePath();
  branches += 1;
  const branch = `edit-${branches}`;
  await repoGit.addWorktree(repoDir, path, branch, 'refs/heads/main');
  const row = await Worktree.create({
    userId,
    projectId,
    sessionId: null,
    branch,
    baseBranch: 'main',
    path,
    startSha: null,
  });
  return { id: row.id, path };
};

const write = async (root: string, files: Record<string, string>): Promise<void> => {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
};

// One edit of each kind a worktree can hold, and the list the hub should give for it.
const editEveryWay = async (path: string): Promise<void> => {
  await write(path, {
    'src/a.ts': 'one\n2\nthree\nfour\n',
    'notes/new.md': 'first\nsecond',
    'ignored.log': 'noise\n',
  });
  await rm(join(path, 'src/b.ts'));
  await git(path, ['mv', 'keep.md', 'moved.md']);
};

const changesPath = (id: number): string => `/api/v1/worktrees/${id}/changes`;

// Catches: a list that leaves out an untracked file or a deletion, counts lines wrong (the last
// line with no newline), lists an ignored file (which a discard would then delete), or carries a
// rename as one path, so the old one can be neither committed nor restored by name.
test('the changes list names every changed path with its line counts, and no ignored file', async () => {
  const { id, path } = await freshWorktree();
  await editEveryWay(path);

  const read = await h.api(userId, 'GET', changesPath(id));

  expect(read.status).toBe(200);
  expect(read.json).toMatchObject({ worktreeId: id, merging: false });
  expect(read.json.files).toEqual([
    { path: 'keep.md', status: 'D', added: 0, removed: 1 },
    { path: 'moved.md', status: 'A', added: 1, removed: 0 },
    { path: 'notes/new.md', status: 'U', added: 2, removed: 0 },
    { path: 'src/a.ts', status: 'M', added: 2, removed: 1 },
    { path: 'src/b.ts', status: 'D', added: 0, removed: 1 },
  ]);
  expect(read.json.token).toMatch(/^[0-9a-f]{64}$/);
});

// Catches: a commit that leaves an untracked file or a deletion out (an add of tracked changes
// only), commits an ignored file, or is written as the hub or an agent rather than the owner.
test('a commit takes every change the owner saw, deletions and new files included, as the owner', async () => {
  const { id, path } = await freshWorktree();
  await editEveryWay(path);
  const seen = (await h.api(userId, 'GET', changesPath(id))).json;

  const done = await h.api(userId, 'POST', `/api/v1/worktrees/${id}/commit`, {
    message: '  Tidy the sources  ',
    paths: seen.files.map((file: { path: string }) => file.path),
  });

  expect(done.status).toBe(200);
  expect(done.json.sha).toMatch(/^[0-9a-f]{40}$/);
  expect(done.json.changes.files).toEqual([]);
  expect(await git(path, ['log', '-1', '--format=%s'])).toBe('Tidy the sources');
  expect(await git(path, ['log', '-1', '--format=%ae'])).not.toContain('ai-hub.invalid');
  expect(await git(path, ['show', '--name-status', '--no-renames', '--format=', 'HEAD'])).toBe(
    'D\tkeep.md\nA\tmoved.md\nA\tnotes/new.md\nM\tsrc/a.ts\nD\tsrc/b.ts',
  );
});

// Catches: a write that reaches a path outside the changes list (outside the worktree, its git
// metadata, a clean file), commits fewer files than are changed (git would carry the rest of the
// index with them), or touches another user's worktree, a removed one or one a removal holds, or
// runs while a merge is in progress. Each refusal leaves HEAD and the files where they were.
test.each([
  ['a path outside the worktree', 'commit', { paths: ['src/a.ts', '../outside.txt'] }, 409],
  ["the worktree's git metadata", 'commit', { paths: ['src/a.ts', '.git'] }, 409],
  ['a file that is not changed', 'commit', { paths: ['src/b.ts'] }, 409],
  ['a list missing a file changed since', 'commit', { unlisted: true }, 409],
  ['an empty message', 'commit', { message: ' ' }, 400],
  ["another user's worktree", 'commit', { as: 'other' }, 404],
  ["another user's worktree", 'discard', { as: 'other' }, 404],
  ['a merge in progress', 'commit', { merging: true }, 409],
  ['a merge in progress', 'discard', { merging: true }, 409],
  ['a worktree a removal holds', 'discard', { held: true }, 409],
  ['a removed worktree', 'commit', { removed: true }, 409],
] as const)('%s: the %s is refused, changing nothing', async (_what, action, input, status) => {
  const { id, path } = await freshWorktree();
  await write(path, { 'src/a.ts': 'changed\n' });
  const head = await git(path, ['rev-parse', 'HEAD']);
  const token = (await h.api(userId, 'GET', changesPath(id))).json.token as string;
  const release: Array<() => void> = [];
  if ('merging' in input) {
    await writeFile(join(repoDir, 'worktrees', path.split('/').at(-1) ?? '', 'MERGE_HEAD'), head);
  }
  if ('held' in input) {
    const { holdForRemoval } = await import('../modules/worktrees/store');
    release.push(holdForRemoval(id));
  }
  if ('unlisted' in input) {
    await write(path, { 'src/c.ts': 'an agent, since\n' });
  }
  if ('removed' in input) {
    const { default: Worktree } = await import('../database/models/Worktree');
    await Worktree.update({ status: 'removed', removedAt: new Date() }, { where: { id } });
  }
  const body =
    action === 'commit'
      ? {
          message: 'message' in input ? input.message : 'Change',
          paths: 'paths' in input ? input.paths : ['src/a.ts'],
        }
      : { token };

  const refused = await h.api(
    'as' in input ? otherUserId : userId,
    'POST',
    `/api/v1/worktrees/${id}/${action}`,
    body,
  );

  release.forEach((done) => {
    done();
  });
  expect(refused.status).toBe(status);
  expect(await git(path, ['rev-parse', 'HEAD'])).toBe(head);
  expect(await readFile(join(path, 'src/a.ts'), 'utf8')).toBe('changed\n');
});

// Catches: a discard that keeps an untracked file or a deletion, throws away an ignored file the
// list never showed, or follows a link out of the worktree and deletes or rewrites what it points
// at.
test('a discard restores tracked files, deletes untracked ones and links, and keeps ignored files', async () => {
  const { id, path } = await freshWorktree();
  await editEveryWay(path);
  const outside = join(h.outsideRoot, `victim-${id}`);
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'a.ts'), 'outside\n');
  await symlink(join(outside, 'a.ts'), join(path, 'link-out'));
  await symlink(outside, join(path, 'folder-out'));
  const seen = (await h.api(userId, 'GET', changesPath(id))).json;

  const done = await h.api(userId, 'POST', `/api/v1/worktrees/${id}/discard`, {
    token: seen.token,
  });

  expect(done.status).toBe(200);
  expect(done.json.discarded).toEqual(seen.files.map((file: { path: string }) => file.path));
  expect(done.json.changes.files).toEqual([]);
  expect(await readFile(join(path, 'src/a.ts'), 'utf8')).toBe(BASE_FILES['src/a.ts']);
  expect(await readFile(join(path, 'keep.md'), 'utf8')).toBe('kept\n');
  expect(await readFile(join(path, 'ignored.log'), 'utf8')).toBe('noise\n');
  await expect(lstat(join(path, 'notes/new.md'))).rejects.toThrow();
  await expect(lstat(join(path, 'link-out'))).rejects.toThrow();
  await expect(lstat(join(path, 'folder-out'))).rejects.toThrow();
  expect(await readFile(join(outside, 'a.ts'), 'utf8')).toBe('outside\n');
});

// Catches: a discard that throws away work changed after the owner looked (the agent still
// writing), whether a file was edited or a new one appeared.
test.each([
  ['an edit of a listed file', { 'src/a.ts': 'the agent again\n' }],
  ['a new file', { 'src/c.ts': 'the agent again\n' }],
])('a discard after %s since the look is refused, changing nothing', async (_what, later) => {
  const { id, path } = await freshWorktree();
  await write(path, { 'src/a.ts': 'the owner\n' });
  const seen = (await h.api(userId, 'GET', changesPath(id))).json;
  await write(path, later);

  const refused = await h.api(userId, 'POST', `/api/v1/worktrees/${id}/discard`, {
    token: seen.token,
  });

  expect(refused.status).toBe(409);
  for (const [file, content] of Object.entries({ 'src/a.ts': 'the owner\n', ...later })) {
    expect(await readFile(join(path, file), 'utf8')).toBe(content);
  }
});
