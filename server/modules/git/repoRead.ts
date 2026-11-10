import { isSha } from './git';
import { bare, fail } from './repoGitRun';

/*
 * Reads of one commit of a hub repository, by git object and never by file system path (the recon
 * tool, recon/recon.ts, and the docs planning suggests, planning/reads.ts). Everything runs on the hardened bare path (repoGitRun.ts), read-only,
 * with literal pathspecs. A path is looked up in the commit's tree, so it cannot climb out of the
 * repository; a symlink is a blob holding its target and is never followed.
 */

export interface TreeEntry {
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  oid: string;
  name: string;
}

// The most a blob read returns.
export const BLOB_READ_CAP = 2 * 1024 * 1024;
// The most a folder listing or a grep reads from git; past it the answer says it was cut.
const LIST_READ_CAP = 512 * 1024;

const ENTRY = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t(.*)$/su;

const entriesOf = (stdout: Buffer): Array<TreeEntry> =>
  stdout
    .toString('utf8')
    .split('\0')
    .flatMap((record) => {
      const match = ENTRY.exec(record);
      if (match === null) return [];
      return [
        {
          mode: match[1] ?? '',
          type: match[2] as TreeEntry['type'],
          oid: match[3] ?? '',
          name: match[4] ?? '',
        },
      ];
    });

const assertSha = (sha: string): void => {
  if (!isSha(sha)) throw new Error('A repository read takes a 40-hex commit sha');
};

// The entry `path` is in the tree of commit `sha`, or null when the commit has nothing there.
export const entryAt = async (
  repoDir: string,
  sha: string,
  path: string,
): Promise<TreeEntry | null> => {
  assertSha(sha);
  const result = await bare(repoDir, ['ls-tree', '-z', sha, '--', path], { cap: LIST_READ_CAP });
  if (!result.ok) fail(`ls-tree in ${repoDir}`, result);
  return entriesOf(result.stdout).find((entry) => entry.name === path.replace(/\/+$/u, '')) ?? null;
};

// The entries of the tree object `oid`, in git's order, and whether the list was cut at the read cap.
export const treeEntries = async (
  repoDir: string,
  oid: string,
): Promise<{ entries: Array<TreeEntry>; complete: boolean }> => {
  assertSha(oid);
  const result = await bare(repoDir, ['ls-tree', '-z', oid], { cap: LIST_READ_CAP });
  if (!result.ok && !result.overflowed) fail(`ls-tree in ${repoDir}`, result);
  const whole = result.overflowed
    ? result.stdout.subarray(0, result.stdout.lastIndexOf(0) + 1)
    : result.stdout;
  return { entries: entriesOf(whole), complete: !result.overflowed };
};

// Every entry of commit `sha` below its root, each named by its path from the root (`ls-tree -r`:
// files, symlinks and submodules, no folders), in git's order, and whether the list was cut at the
// read cap.
export const filesAt = async (
  repoDir: string,
  sha: string,
): Promise<{ entries: Array<TreeEntry>; complete: boolean }> => {
  assertSha(sha);
  const result = await bare(repoDir, ['ls-tree', '-r', '-z', sha], { cap: LIST_READ_CAP });
  if (!result.ok && !result.overflowed) fail(`ls-tree in ${repoDir}`, result);
  const whole = result.overflowed
    ? result.stdout.subarray(0, result.stdout.lastIndexOf(0) + 1)
    : result.stdout;
  return { entries: entriesOf(whole), complete: !result.overflowed };
};

// The first BLOB_READ_CAP bytes of the blob `oid`, and whether the blob was longer.
export const readBlob = async (
  repoDir: string,
  oid: string,
): Promise<{ bytes: Buffer; truncated: boolean }> => {
  assertSha(oid);
  const result = await bare(repoDir, ['cat-file', 'blob', oid], { cap: BLOB_READ_CAP });
  if (!result.ok && !result.overflowed) fail(`cat-file in ${repoDir}`, result);
  return { bytes: result.stdout, truncated: result.overflowed };
};

export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

// git rejected the pattern: the agent can fix it.
export class PatternError extends Error {
  override readonly name = 'PatternError';
}

/*
 * Lines of commit `sha` matching the extended regular expression `pattern` (binary files skipped),
 * under `under` when given (a file or a folder), at most `max` of them in git's order. `more` is
 * true when there were others.
 */
export const grepCommit = async (
  repoDir: string,
  sha: string,
  pattern: string,
  { under, max }: { under: string | null; max: number },
): Promise<{ hits: Array<GrepHit>; more: boolean }> => {
  assertSha(sha);
  const result = await bare(
    repoDir,
    [
      'grep',
      '-I',
      '-n',
      '-z',
      '-E',
      '--no-color',
      '-e',
      pattern,
      sha,
      '--',
      ...(under === null ? [] : [under]),
    ],
    { cap: LIST_READ_CAP },
  );
  if (!result.ok && !result.overflowed) {
    // exit 1 with nothing said is "no match"
    if (!result.timedOut && result.exitCode === 1 && result.stderr.trim() === '') {
      return { hits: [], more: false };
    }
    if (
      !result.timedOut &&
      result.exitCode === 128 &&
      /-e option|command line/u.test(result.stderr)
    ) {
      throw new PatternError(
        `git cannot use "${pattern}" as an extended regular expression: ${
          result.stderr
            .replace(/^fatal: /u, '')
            .split('\n')[0]
            ?.trim() ?? ''
        }`,
      );
    }
    fail(`grep in ${repoDir}`, result);
  }
  // with -z -n each record is `<sha>:<path>\0<line>\0<text>\n`
  const prefix = `${sha}:`;
  const hits: Array<GrepHit> = [];
  let more = result.overflowed;
  const text = result.stdout.toString('utf8');
  const lines = text.split('\n');
  // a cut-off output ends mid-record: its last piece is not a whole hit
  if (result.overflowed) lines.pop();
  for (const record of lines) {
    if (record === '') continue;
    const [name, line, ...rest] = record.split('\0');
    if (name === undefined || line === undefined || !name.startsWith(prefix)) continue;
    if (hits.length === max) {
      more = true;
      break;
    }
    hits.push({ path: name.slice(prefix.length), line: Number(line), text: rest.join('\0') });
  }
  return { hits, more };
};
