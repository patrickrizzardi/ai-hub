import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { GitError } from '../git/errors';
import { parseStatus } from '../git/repoGitChanges';
import { linesIn } from '../git/repoGitInspect';
import { local, localOk, tipOf } from '../git/repoGitRun';
import { parseAddedDeleted, parsePatch } from './diffParse';
import type { DiffedFile } from './diffParse';
import type { CollidingFile } from './collisions';

/*
 * Reads what a worktree's branch changed, for the live work data (LiveWork.ts ChangedFile), on the
 * hub's hardened local git (git/repoGitRun.ts). Two reads, the cheap one run often and the dear one
 * only when the cheap one says something changed:
 *
 *  - readSignature: `git status` and one lstat per changed file, hashed with HEAD and the base
 *    branch's tip. Two git processes, no file read, whatever the size of the diff. It also yields
 *    each changed file's size and mtime, which is how a write is told from a file that stayed as it
 *    was (the writes-per-minute meter).
 *  - readChangedFiles: the worktree against the merge-base of its base branch and HEAD, so
 *    committed, uncommitted and untracked work all count: one merge-base, two diffs (added and
 *    deleted files by their counts, every other file by its -U0 hunks) and a line count per new
 *    untracked file. Contents of added and deleted files are never read by the diffs.
 */

export interface Signature {
  // changes whenever the worktree's changed files, their contents, HEAD or the base's tip do
  text: string;
  // each changed path's size and mtime ("gone" for a deleted one)
  fileSignatures: Map<string, string>;
  // the untracked files, which git's diff does not list
  untracked: Array<string>;
}

const fileSignature = async (worktreePath: string, file: string): Promise<string> => {
  const info = await lstat(join(worktreePath, file)).catch(() => null);
  return info === null ? 'gone' : `${info.size}:${info.mtimeMs}`;
};

/*
 * O(changed files) time and memory plus two git processes (status walks the worktree, using git's
 * own index stat cache). Throws a GitError when git fails or the base branch has no commit.
 */
export const readSignature = async (
  repoDir: string,
  worktreePath: string,
  baseRef: string,
): Promise<Signature> => {
  const { head, entries } = parseStatus(
    await localOk({
      repoDir,
      path: worktreePath,
      args: [
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=all',
      ],
    }),
  );
  const baseTip = await tipOf(repoDir, baseRef);
  if (baseTip === null) {
    throw new GitError(
      `The base branch ${baseRef} has no commit in the hub's repository.`,
      'worktreeFailed',
    );
  }
  const fileSignatures = new Map<string, string>();
  const hash = createHash('sha256').update(`${head ?? 'none'}\0${baseTip}`);
  for (const { path, status } of entries) {
    const signature = await fileSignature(worktreePath, path);
    fileSignatures.set(path, signature);
    hash.update(`\0${status}:${path}:${signature}`);
  }
  return {
    text: hash.digest('hex'),
    fileSignatures,
    untracked: entries.filter((entry) => entry.status === 'U').map((entry) => entry.path),
  };
};

// Line counts of untracked files already read, by path, valid while the file's signature is the same.
export type UntrackedCounts = Map<string, { signature: string; additions: number }>;

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all'];

const mergeBaseOf = async (
  repoDir: string,
  worktreePath: string,
  baseRef: string,
): Promise<string> => {
  const result = await local({
    repoDir,
    path: worktreePath,
    args: ['merge-base', baseRef, 'HEAD'],
  });
  const sha = result.stdout.toString('utf8').trim();
  if (!result.ok || sha === '') {
    throw new GitError(
      `The branch and its base ${baseRef} have no common commit, so its changes cannot be told.`,
      'worktreeFailed',
    );
  }
  return sha;
};

const byPath = (a: { path: string }, b: { path: string }): number =>
  a.path < b.path ? -1 : Number(a.path > b.path);

/*
 * Every file the worktree changed against the merge-base, sorted by path (LiveWork.ts ChangedFile).
 * An untracked file is `added` with its line count, 0 for a binary one or one over 256 KiB
 * (git/repoGitInspect.ts linesIn); `counts` keeps the counts between calls so an untracked file
 * that did not change is not read again. Time: three git processes plus one read per new or changed
 * untracked file; memory: the hunks and the file list. Throws a GitError when git fails.
 */
export const readChangedFiles = async (
  { repoDir, worktreePath, baseRef }: { repoDir: string; worktreePath: string; baseRef: string },
  signature: Signature,
  counts: UntrackedCounts,
): Promise<Array<CollidingFile>> => {
  const mergeBase = await mergeBaseOf(repoDir, worktreePath, baseRef);
  const addedDeleted = await localOk({
    repoDir,
    path: worktreePath,
    args: [
      'diff',
      '--raw',
      '--numstat',
      '-z',
      '-M',
      '--no-abbrev',
      '--diff-filter=AD',
      ...DIFF_FLAGS,
      mergeBase,
      '--',
    ],
  });
  const patch = await localOk({
    repoDir,
    path: worktreePath,
    args: ['diff', '-U0', '-M', '--diff-filter=ad', ...DIFF_FLAGS, mergeBase, '--'],
  });
  const diffed: Array<DiffedFile> = [
    ...parseAddedDeleted(addedDeleted.toString('utf8')),
    ...parsePatch(patch.toString('utf8')),
  ];

  const stale = signature.untracked.filter(
    (file) => counts.get(file)?.signature !== signature.fileSignatures.get(file),
  );
  const read = await linesIn(worktreePath, stale);
  for (const file of stale) {
    counts.set(file, {
      signature: signature.fileSignatures.get(file) ?? 'gone',
      additions: read.get(file) ?? 0,
    });
  }
  const stillUntracked = new Set(signature.untracked);
  for (const file of counts.keys()) if (!stillUntracked.has(file)) counts.delete(file);
  const untracked: Array<DiffedFile> = signature.untracked.map((file) => ({
    path: file,
    status: 'added',
    additions: counts.get(file)?.additions ?? 0,
    deletions: 0,
    baseRanges: [],
    binary: false,
  }));
  return [...diffed, ...untracked].sort(byPath);
};
