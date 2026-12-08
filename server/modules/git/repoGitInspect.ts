import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { isSha } from './git';
import { bare, fail, localOk, tipOf } from './repoGitRun';

// the changed paths of a worktree, as git status lists them
interface Changed {
  path: string;
}

/*
 * What repoGit.ts reads of a worktree beyond git's own answers: its files, for conflict markers and
 * for the line counts of untracked ones;
 * a fingerprint of what removing it would lose; the commits a branch has that GitHub lacks; and
 * whether a branch name clashes with another as a folder of it.
 */

// The most of a file read when looking for conflict markers.
const MARKER_READ_CAP = 1024 * 1024;

// read only, never through a symlink, never waiting on a FIFO or a device
// oxlint-disable-next-line no-bitwise -- open's flags are a bit set
const SAFE_OPEN = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/*
 * Reads one file of the worktree for a check, safely: its folder's real path must be inside the
 * worktree, the file is opened once without following a symlink and without blocking (a FIFO
 * swapped in cannot hold the project's lock), the open descriptor must be a regular file, and at
 * most `cap` bytes are read from it (a sparse file of gigabytes costs nothing). Null for anything
 * else.
 */
export const readInside = async (
  root: string,
  path: string,
  file: string,
  cap: number,
): Promise<Buffer | null> => {
  const full = join(path, file);
  const folder = await realpath(dirname(full)).catch(() => null);
  if (folder === null || (folder !== root && !folder.startsWith(`${root}${sep}`))) return null;
  const handle = await open(join(folder, basename(full)), SAFE_OPEN).catch(() => null);
  if (handle === null) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    const buffer = Buffer.alloc(Math.min(cap, info.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

// The most of an untracked file read to count its lines; a larger one is not counted.
const LINE_COUNT_CAP = 256 * 1024;

/*
 * How many lines each file holds, read the same safe way: null for one that is not a regular file
 * inside the worktree, is larger than LINE_COUNT_CAP, or holds a NUL (binary, as git judges it).
 * A last line with no newline counts.
 */
export const linesIn = async (
  path: string,
  files: Array<string>,
): Promise<Map<string, number | null>> => {
  const root = await realpath(path);
  const counts = new Map<string, number | null>();
  for (const file of files) {
    const bytes = await readInside(root, path, file, LINE_COUNT_CAP + 1);
    if (bytes === null || bytes.length > LINE_COUNT_CAP || bytes.includes(0)) {
      counts.set(file, null);
      continue;
    }
    let lines = 0;
    for (const byte of bytes) if (byte === 0x0a) lines += 1;
    counts.set(file, bytes.length > 0 && bytes.at(-1) !== 0x0a ? lines + 1 : lines);
  }
  return counts;
};

export const markersIn = async (path: string, files: Array<string>): Promise<Array<string>> => {
  const root = await realpath(path);
  const marked: Array<string> = [];
  for (const file of files) {
    const bytes = await readInside(root, path, file, MARKER_READ_CAP);
    if (bytes !== null && /^(<{7}|>{7})( |$)/m.test(bytes.toString('utf8'))) marked.push(file);
  }
  return marked;
};

/*
 * A fingerprint of what removing the worktree would throw away, to pin an approval to the work it
 * was asked about rather than to its counts: the status listing, and for every changed or untracked
 * path its size, change time and inode (rewriting a file, even to the same length, changes it), the
 * HEAD and the commits not on GitHub. No file is read.
 */
export const fingerprint = async (
  repoDir: string,
  path: string,
  {
    entries,
    head,
    unpushed,
  }: { entries: Array<Changed>; head: string | null; unpushed: Array<string> },
): Promise<string> => {
  const listing = await localOk({
    repoDir,
    path,
    args: ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=all'],
  });
  const hash = createHash('sha256').update(listing);
  for (const { path: changed } of entries) {
    const info = await lstat(join(path, changed)).catch(() => null);
    hash.update(
      `\0${changed}:${info === null ? 'gone' : `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`}`,
    );
  }
  hash.update(`\0${head ?? 'none'}\0${unpushed.join(',')}`);
  return hash.digest('hex');
};

// The commits `tip` has that none of `refs` has, newest first (their ids, for a fingerprint).
export const commitsNotIn = async (
  repoDir: string,
  tip: string,
  refs: Array<string>,
): Promise<Array<string>> => {
  const known: Array<string> = [];
  for (const ref of refs) if ((await tipOf(repoDir, ref)) !== null) known.push(ref);
  const result = await bare(repoDir, ['rev-list', tip, '--not', ...known, '--']);
  if (!result.ok) fail(`rev-list in ${repoDir}`, result);
  return result.stdout
    .toString('utf8')
    .split('\n')
    .filter((line) => isSha(line));
};

/*
 * A branch name that clashes with an existing one as a folder or a file of it (fix against
 * fix/login): git cannot hold both, and refuses with a lock error. Answers the clashing branch, or
 * null.
 */
export const refClash = async (repoDir: string, branch: string): Promise<string | null> => {
  const result = await bare(repoDir, [
    'for-each-ref',
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes/origin',
  ]);
  if (!result.ok) fail(`for-each-ref in ${repoDir}`, result);
  for (const ref of result.stdout.toString('utf8').split('\n')) {
    const name = ref.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/origin\//, '');
    if (name === '' || name === 'HEAD' || name === branch) continue;
    if (name.startsWith(`${branch}/`) || branch.startsWith(`${name}/`)) return name;
  }
  return null;
};

export const nulList = (out: Buffer): Array<string> =>
  out
    .toString('utf8')
    .split('\0')
    .filter((name) => name !== '');

// A path git would read submodule settings from: any part of it named .gitmodules.
const isGitmodules = (name: string): boolean => name.split('/').includes('.gitmodules');

/*
 * The entries a listing names that refusedEntries guards, path to "<mode> <sha>": submodule
 * entries (mode 160000) and every .gitmodules, whatever its mode or folder. ls-files --stage prints
 * "<mode> <sha> <stage>\t<path>", ls-tree "<mode> <type> <sha>\t<path>", each record NUL-ended.
 */
const guardedIn = (out: Buffer, shaField: number): Map<string, string> => {
  const entries = new Map<string, string>();
  for (const record of nulList(out)) {
    const tab = record.indexOf('\t');
    const name = record.slice(tab + 1);
    const fields = record.slice(0, tab).split(' ');
    const mode = fields[0] ?? '';
    if (mode === '160000' || isGitmodules(name)) {
      entries.set(name, `${mode} ${fields[shaField] ?? ''}`);
    }
  }
  return entries;
};

const treeGuarded = async (
  repoDir: string,
  path: string,
  treeish: string,
): Promise<Map<string, string>> =>
  guardedIn(await localOk({ repoDir, path, args: ['ls-tree', '-r', '-z', treeish, '--'] }), 2);

/*
 * What a commit would change that the hub never commits for an agent, whichever paths were named
 * or staged: a submodule entry, or a .gitmodules (at any depth, any mode, added, changed or
 * deleted), that the index holds differently from HEAD (none on a branch with no commit yet) and,
 * during a merge, from MERGE_HEAD (whose base may bring real ones). Read from the index itself
 * (ls-files), and for submodule entries also from the staged diff of the paths staged now, renames
 * off so every record is one path.
 */
export const refusedEntries = async (
  repoDir: string,
  path: string,
  { staging, merging, hasHead }: { staging: Array<string>; merging: boolean; hasHead: boolean },
): Promise<Array<string>> => {
  const index = guardedIn(await localOk({ repoDir, path, args: ['ls-files', '--stage', '-z'] }), 1);
  const parents = [hasHead ? await treeGuarded(repoDir, path, 'HEAD') : new Map<string, string>()];
  if (merging) parents.push(await treeGuarded(repoDir, path, 'MERGE_HEAD'));
  const names = new Set([
    ...index.keys(),
    ...parents.flatMap((tree) => [...tree.keys()].filter(isGitmodules)),
  ]);
  const found = new Set(
    [...names].filter((name) => !parents.some((tree) => tree.get(name) === index.get(name))),
  );
  if (staging.length > 0) {
    const raw = nulList(
      await localOk({
        repoDir,
        path,
        args: [
          'diff',
          '--cached',
          '--raw',
          '-z',
          '--no-renames',
          '--ignore-submodules=dirty',
          '--',
          ...staging,
        ],
      }),
    );
    // each record: ":<old mode> <new mode> <old sha> <new sha> <status>" then its path
    for (let at = 0; at + 1 < raw.length; at += 2) {
      if ((raw[at] ?? '').split(' ')[1] === '160000') found.add(raw[at + 1] ?? '');
    }
  }
  return [...found];
};
