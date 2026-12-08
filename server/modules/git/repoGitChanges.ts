import type { WorktreeChangeStatus } from '../../../shared/validation/Worktree';
import { EMPTY_TREE_SHA, isSha } from './git';
import { linesIn } from './repoGitInspect';
import { hasPath, localOk, worktreeGitDir } from './repoGitRun';
import { join } from 'node:path';

/*
 * What a worktree holds that is not committed, file by file, with its line counts: the list the
 * Editor's hub bar and its close prompt show the owner (worktrees/ownerChanges.ts). Read on the
 * hardened local path (repoGitRun.ts), with renames off, so a moved file reads as the deletion of
 * its old path and the addition of its new one, each a path a commit or a discard can name.
 * Untracked files are listed one by one, ignored ones never.
 */

export interface ChangedFile {
  path: string;
  status: WorktreeChangeStatus;
  added: number | null;
  removed: number | null;
}

export interface WorktreeChanges {
  // the commit HEAD is on; null on a branch with no commit
  head: string | null;
  merging: boolean;
  files: Array<ChangedFile>;
  // paths whose deletion the index holds already: gone from disk and index both, so `git add`
  // cannot name them, and a commit takes them with the rest of the index
  stagedDeletions: Array<string>;
}

// X (the index) and Y (the work tree) of one ordinary record, as one status letter.
const statusOf = (codes: string): WorktreeChangeStatus => {
  if (codes.includes('D')) return 'D';
  if (codes.startsWith('A')) return 'A';
  if (codes.includes('T')) return 'T';
  return 'M';
};

/*
 * `git status --porcelain=v2 -z --no-renames`: "1 XY sub mH mI mW hH hI path" for a change,
 * "u XY sub m1 m2 m3 mW h1 h2 h3 path" for a conflict, "? path" for an untracked file, and
 * "# branch.oid <sha>" for HEAD. With renames off no record carries a second path.
 */
export const parseStatus = (
  out: Buffer,
): {
  head: string | null;
  entries: Array<{ path: string; status: WorktreeChangeStatus }>;
  stagedDeletions: Array<string>;
} => {
  let head: string | null = null;
  const entries: Array<{ path: string; status: WorktreeChangeStatus }> = [];
  const stagedDeletions: Array<string> = [];
  for (const record of out.toString('utf8').split('\0')) {
    if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length);
      head = isSha(oid) ? oid : null;
    } else if (record.startsWith('? ')) {
      entries.push({ path: record.slice(2), status: 'U' });
    } else if (record.startsWith('1 ') || record.startsWith('u ')) {
      const fields = record.split(' ');
      const codes = fields[1] ?? '';
      const path = fields.slice(record.startsWith('1 ') ? 8 : 10).join(' ');
      entries.push({ path, status: record.startsWith('u ') ? 'C' : statusOf(codes) });
      if (record.startsWith('1 ') && codes.startsWith('D')) stagedDeletions.push(path);
    }
  }
  return { head, entries, stagedDeletions };
};

// `git diff --numstat -z`: "added\tremoved\tpath" per record, "-\t-" for a binary file.
const parseNumstat = (out: Buffer): Map<string, { added: number; removed: number } | null> => {
  const counts = new Map<string, { added: number; removed: number } | null>();
  for (const record of out.toString('utf8').split('\0')) {
    const [added = '', removed = '', ...rest] = record.split('\t');
    if (rest.length === 0) continue;
    counts.set(
      rest.join('\t'),
      added === '-' ? null : { added: Number(added), removed: Number(removed) },
    );
  }
  return counts;
};

export const listChanges = async (repoDir: string, path: string): Promise<WorktreeChanges> => {
  const { head, entries, stagedDeletions } = parseStatus(
    await localOk({
      repoDir,
      path,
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
  const tracked = parseNumstat(
    await localOk({
      repoDir,
      path,
      args: [
        'diff',
        '--numstat',
        '-z',
        '--no-renames',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--ignore-submodules=all',
        head ?? EMPTY_TREE_SHA,
        '--',
      ],
    }),
  );
  const untracked = await linesIn(
    path,
    entries.filter((entry) => entry.status === 'U').map((entry) => entry.path),
  );
  const files = entries
    .map((entry): ChangedFile => {
      if (entry.status === 'U') {
        return { ...entry, added: untracked.get(entry.path) ?? null, removed: 0 };
      }
      const counted = tracked.get(entry.path) ?? null;
      return { ...entry, added: counted?.added ?? null, removed: counted?.removed ?? null };
    })
    .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
  const merging = await hasPath(join(worktreeGitDir(repoDir, path), 'MERGE_HEAD'));
  return { head, merging, files, stagedDeletions };
};
