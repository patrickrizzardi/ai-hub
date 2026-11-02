import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_TREE_SHA, createGit } from '../modules/git/git';
import { commitFiles } from './harness';

/*
 * The git runner's local reads (modules/git/git.ts mainTip and changedPaths), against a real
 * repository made in the test with the module's own init. High tier: the board's file triggers
 * pass shas from the database to these reads, and a workspace's file names are untrusted input.
 */

describe('git reads of a workspace', () => {
  // Bug caught: main's tip misread (or a branch with no commit read as one), a changed path missed
  // or a path from before `from` listed, a value shaped like an option reaching git as one (it
  // would write a file), or a folder that is not a repository read as the repository above it.
  test('reads main and the paths a commit changed, and hostile values stay data', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'git-read-'));
    try {
      const git = createGit();
      await git.init(directory);
      expect(await git.mainTip(directory)).toBeNull();
      await commitFiles(directory, { 'a.txt': 'a' });
      const first = (await git.mainTip(directory)) ?? '';
      await commitFiles(directory, { '--output=x': 'x', 'sub/b.txt': 'b' });
      const second = (await git.mainTip(directory)) ?? '';
      expect(second).toMatch(/^[0-9a-f]{40}$/);
      expect(second).not.toBe(first);
      expect(await git.changedPaths(directory, first, second)).toEqual({
        paths: ['--output=x', 'sub/b.txt'],
        complete: true,
      });
      expect(await git.changedPaths(directory, EMPTY_TREE_SHA, first)).toEqual({
        paths: ['a.txt'],
        complete: true,
      });
      const before = (await readdir(directory)).sort();
      for (const hostile of ['--output=x', '../x', `${first} --output=y`]) {
        await expect(git.changedPaths(directory, hostile, second)).rejects.toThrow();
      }
      expect((await readdir(directory)).sort()).toEqual(before);
      const plain = join(directory, 'plain');
      await mkdir(plain);
      await expect(git.mainTip(plain)).rejects.toMatchObject({ kind: 'readFailed' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  // Bug caught: a workspace whose .git is a `gitdir:` file, or borrows another repository's objects,
  // sending the read to a repository that is not the workspace's (a planted pointer would let the
  // workspace's contents decide which repository the hub reads).
  test('a .git file or alternates pointing at another repository are refused', async () => {
    const root = await mkdtemp(join(tmpdir(), 'git-read-'));
    try {
      const git = createGit();
      const elsewhere = join(root, 'elsewhere');
      const workspace = join(root, 'workspace');
      await Promise.all([mkdir(elsewhere), mkdir(workspace)]);
      await git.init(elsewhere);
      await commitFiles(elsewhere, { 'secret.txt': 's' });
      await writeFile(join(workspace, '.git'), `gitdir: ${join(elsewhere, '.git')}\n`);
      await expect(git.mainTip(workspace)).rejects.toMatchObject({ kind: 'readFailed' });
      await rm(join(workspace, '.git'));
      await git.init(workspace);
      await writeFile(
        join(workspace, '.git', 'objects', 'info', 'alternates'),
        `${join(elsewhere, '.git', 'objects')}\n`,
      );
      await expect(git.mainTip(workspace)).rejects.toMatchObject({ kind: 'readFailed' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
