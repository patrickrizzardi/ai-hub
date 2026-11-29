import { lstat, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { removeTree } from '../sandbox/removeTree';
import { GitError } from './errors';
import { baseEnv, isSha } from './git';
import {
  bare,
  fail,
  hasPath,
  LIST_CAP,
  local,
  LOCAL_TIMEOUT_MS,
  localOk,
  remoteRef,
  remoteUrl,
  spawnGit,
  tipOf,
  withRunner,
  worktreeGitDir,
} from './repoGitRun';
import type { Identity, Remote, Runner } from './repoGitRun';
import * as hubRepo from './hubRepo';
import type { HubRepoGit } from './hubRepo';
import { commitDiff, commitInfo } from './repoGitShow';
import type { CommitInfo } from './repoGitShow';
import {
  commitsNotIn,
  fingerprint as fingerprintOf,
  markersIn,
  nulList,
  refClash,
  refusedEntries,
} from './repoGitInspect';

export type { Identity } from './repoGitRun';

/*
 * The git a session's worktree runs on, in the hub process (worktrees/, the git_* hub tools): a
 * hub-owned bare repository per project (WORKTREES_ROOT/.repos/<projectId>.git) that the worktrees
 * are checked out of, and the worktrees themselves. Built on git.ts's spawn (argv only, a clean
 * environment, a hard timeout, the token in a scoped header).
 *
 * Everything an agent can write is treated as hostile, because this git runs unconfined, beside the
 * user's GitHub token and the database:
 *  - The repository is named outright (GIT_DIR, and GIT_WORK_TREE for a worktree), never found by
 *    walking up from a folder, so a `.git` file or folder the agent plants in its worktree is never
 *    read, and every run, the config checks included, runs inside the repository or the worktree,
 *    never in the hub's own working directory (a checkout with its own .git). Worktree metadata is
 *    <repo>/worktrees/<the worktree folder's name>, a hub-minted uuid.
 *  - The repository is the hub's, never a `.git` of a project workspace (one made before the hub's
 *    layout is an agent's; worktrees/shared.ts), and the sandbox mounts it read-only
 *    (claude/confine.ts). Even so, before
 *    every operation its config is listed with includes off
 *    and refused unless every key is one `git init --bare` itself writes (SAFE_KEYS), and a
 *    repository with alternates or a commondir of its own is refused: a filter, diff or merge
 *    driver, an include, a url rewrite or a proxy can only come from a key outside that list.
 *  - Every run carries command-line settings (GIT_CONFIG_COUNT, which outranks any file) that turn
 *    off what runs a program or reaches elsewhere: hooks, fsmonitor, credential helpers, the ssh
 *    command, askpass, pager and editors, signing, external diff, proxies, submodule recursion,
 *    background gc (repoGitRun.ts HARDENED).
 *  - A nested repository an agent makes in its worktree is never entered: diffs and statuses ignore
 *    submodules, the tracked changes a commit stages are listed that way rather than by
 *    `add --update` (which enters them whatever the settings say), and a commit refuses to stage a
 *    submodule entry or a .gitmodules change, so no later git can be led into one. GIT_ALLOW_PROTOCOL allows https alone (or nothing, for a local operation), so
 *    no rewrite can send a fetch or push to file://, ssh:// or ext::.
 *  - Paths an agent names are literal (GIT_LITERAL_PATHSPECS) and follow `--`; branch names are
 *    checked by the caller (shared/validation/Worktree.ts isBranchName) and reach git only as
 *    refs/heads/<name> or refs/remotes/origin/<name>; revisions are those refs or 40-hex shas.
 *  - The remote is always https://github.com/<owner>/<repo>.git, built here from the project's
 *    stored address; no remote name or URL is ever read from the repository. The token travels as
 *    an Authorization header scoped to exactly that address, in the process's environment, never
 *    in argv (which `ps` shows) or a URL, and is scrubbed from everything logged.
 *  - Output is capped, parsed where it is structured, and failures throw a GitError whose text
 *    says what went wrong in words the agent can act on (repoGitRun.ts explainFailure) and names
 *    only paths, refs and setting names; git's own stderr goes to the log, scrubbed. A git stopped
 *    at its timeout gets SIGTERM before SIGKILL, and a write's leftover lock files are cleared.
 *  - Whether work is on GitHub is read from the branch as last fetched (refs/remotes/origin/*),
 *    never from what the hub remembers pushing: a branch deleted or rewritten on GitHub since makes
 *    that work unpushed again.
 *
 * remoteBase exists so a test can stand a local git server in for github.com through this same
 * path (harness.ts), the way git.ts's GitOptions does; no environment variable, setting or request
 * field reaches it.
 */

export interface RepoGitOptions {
  // where github.com is: https://github.com, or a test's local server
  remoteBase?: string;
  // the transports a fetch or push may use; https alone unless a test's server needs another
  allowProtocol?: string;
  // what spawns each git this repoGit runs (a test's stand-in for git); left out, git.ts run
  runner?: Runner;
}

// One changed path as `git status` sees it: X the index, Y the work tree ('?' untracked), and
// whether it is still in conflict from a merge.
export interface StatusEntry {
  path: string;
  index: string;
  tree: string;
  conflicted: boolean;
}

export interface WorktreeState {
  // the commit HEAD is on; null on a branch with no commit
  head: string | null;
  entries: Array<StatusEntry>;
  // a merge git_sync started is waiting to be committed or aborted
  merging: boolean;
}

export interface LogEntry {
  sha: string;
  author: string;
  date: string;
  subject: string;
  // the message after the subject line, trimmed; '' when the commit has none or bodies were not asked
  body: string;
}

export type DiffMode = 'unstaged' | 'staged' | 'base';

export interface Capped {
  text: string;
  truncated: boolean;
}

export type SyncResult =
  | { state: 'upToDate' | 'fastForward' | 'merged'; head: string }
  | { state: 'conflicts'; paths: Array<string> };

export type PushResult =
  { state: 'pushed' | 'upToDate' } | { state: 'rejected'; reason: string; diverged: boolean };

export interface RepoGit extends HubRepoGit {
  // the bare repository, made empty (its HEAD on main) if it is not there yet, and checked
  ensureRepo: (repoDir: string) => Promise<void>;
  // every branch of the project's GitHub repository as refs/remotes/origin/*, pruned
  fetch: (repoDir: string, slug: string, token: string) => Promise<void>;
  // the commit refs/remotes/origin/<branch> is on, or null
  remoteTip: (repoDir: string, branch: string) => Promise<string | null>;
  // the commit any ref or sha names, or null
  tipOf: (repoDir: string, ref: string) => Promise<string | null>;
  // whether `ancestor` is `descendant` or in its history; false when either is unknown here
  isAncestor: (repoDir: string, ancestor: string, descendant: string) => Promise<boolean>;
  // how many commits `tip` has that none of `refs` (refs or shas; unknown ones left out) has
  countNotIn: (repoDir: string, tip: string, refs: Array<string>) => Promise<number>;
  // a new branch at `startRef` (a full ref: refs/remotes/origin/<base> on GitHub, refs/heads/<base>
  // in a project with none) checked out into `path`, which must not exist yet; a null startRef
  // checks out the existing local branch instead
  addWorktree: (
    repoDir: string,
    path: string,
    branch: string,
    startRef: string | null,
  ) => Promise<void>;
  // the folder, its metadata and (unless keepBranch) its local branch, each only if still there
  dropWorktree: (
    repoDir: string,
    path: string,
    branch: string,
    options?: { keepBranch?: boolean },
  ) => Promise<void>;
  status: (repoDir: string, path: string) => Promise<WorktreeState>;
  diff: (
    repoDir: string,
    path: string,
    input: { mode: DiffMode; baseRef: string; paths: Array<string>; cap: number },
  ) => Promise<Capped>;
  log: (
    repoDir: string,
    path: string,
    limit: number,
    options?: { bodies?: boolean },
  ) => Promise<Array<LogEntry>>;
  // one commit by its full sha, read from the bare repository, so no worktree is needed: its author,
  // date and whole message, and its diff (cut at `cap` bytes, limited to `paths` when given)
  commitInfo: (repoDir: string, sha: string) => Promise<CommitInfo>;
  commitDiff: (
    repoDir: string,
    sha: string,
    input: { paths: Array<string>; cap: number },
  ) => Promise<Capped>;
  // commits HEAD has that `ref` lacks, and the other way round
  aheadBehind: (
    repoDir: string,
    path: string,
    ref: string,
  ) => Promise<{ ahead: number; behind: number } | null>;
  // stages `paths` (or, with none, every tracked change) and commits; the new sha
  commit: (
    repoDir: string,
    path: string,
    input: { message: string; paths: Array<string>; trailers: Array<string>; by: Identity },
  ) => Promise<string>;
  // `sha` to refs/heads/<branch> on GitHub, never forced; on success the remote-tracking ref
  // follows, as a fetch would have it
  push: (
    repoDir: string,
    input: { slug: string; token: string; sha: string; branch: string },
  ) => Promise<PushResult>;
  // fast-forwards to `baseRef` or merges it, named `base` in the merge commit's message; conflicts
  // are left in the tree to resolve
  merge: (
    repoDir: string,
    path: string,
    input: { base: string; baseRef: string; by: Identity },
  ) => Promise<SyncResult>;
  abortMerge: (repoDir: string, path: string) => Promise<void>;
  // the files of conflicted paths that still hold conflict markers, read inside the worktree only
  markersIn: (path: string, files: Array<string>) => Promise<Array<string>>;
  // a fingerprint of what removing the worktree would throw away (see fingerprint below)
  fingerprint: (repoDir: string, path: string, unpushed: Array<string>) => Promise<string>;
  // the commits `tip` has that none of `refs` has, newest first
  commitsNotIn: (repoDir: string, tip: string, refs: Array<string>) => Promise<Array<string>>;
  // an existing branch the name clashes with as a folder or file of it, or null
  refClash: (repoDir: string, branch: string) => Promise<string | null>;
}

const CHECKOUT_TIMEOUT_MS = 120_000;

const ensureRepo = async (repoDir: string): Promise<void> => {
  if (!(await hasPath(join(repoDir, 'HEAD')))) {
    await mkdir(repoDir, { recursive: true });
    // no template: no sample hooks, no info/exclude, nothing the hub did not decide on
    const result = await spawnGit({
      args: ['init', '--quiet', '--bare', '--template=', '--initial-branch=main', repoDir],
      cwd: repoDir,
      env: baseEnv({ allowProtocol: '' }),
      timeoutMs: LOCAL_TIMEOUT_MS,
    });
    if (!result.ok) throw new Error(`git init --bare ${repoDir} failed: ${result.stderr.trim()}`);
  }
  await bare(repoDir, ['rev-parse', '--git-dir']);
};

const fetchAll = async (
  remote: Remote,
  repoDir: string,
  { slug, token }: { slug: string; token: string },
): Promise<void> => {
  const result = await bare(
    repoDir,
    [
      'fetch',
      '--quiet',
      '--prune',
      '--no-tags',
      '--no-write-fetch-head',
      '--',
      remoteUrl(remote, slug),
      '+refs/heads/*:refs/remotes/origin/*',
    ],
    { network: { remote, slug, token }, writes: true },
  );
  if (!result.ok) fail(`fetch of ${slug}`, result, { token, remote: true });
};

const isAncestor = async (
  repoDir: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> => {
  if ((await tipOf(repoDir, ancestor)) === null || (await tipOf(repoDir, descendant)) === null) {
    return false;
  }
  const result = await bare(repoDir, ['merge-base', '--is-ancestor', ancestor, descendant]);
  if (result.ok) return true;
  // exit 1 is "not an ancestor"; anything else is git failing to say
  if (!result.timedOut && result.exitCode === 1) return false;
  return fail(`merge-base in ${repoDir}`, result);
};

const countNotIn = async (repoDir: string, tip: string, refs: Array<string>): Promise<number> => {
  const known: Array<string> = [];
  for (const ref of refs) if ((await tipOf(repoDir, ref)) !== null) known.push(ref);
  const result = await bare(repoDir, ['rev-list', '--count', tip, '--not', ...known, '--']);
  if (!result.ok) fail(`rev-list in ${repoDir}`, result);
  const count = Number(result.stdout.toString('utf8').trim());
  return Number.isSafeInteger(count) ? count : 0;
};

const addWorktree = async (
  repoDir: string,
  { path, branch, startRef }: { path: string; branch: string; startRef: string | null },
): Promise<void> => {
  const result = await bare(
    repoDir,
    startRef === null
      ? ['worktree', 'add', '--quiet', '--', path, branch]
      : ['worktree', 'add', '--quiet', '--no-track', '-b', branch, '--', path, startRef],
    // a checkout of a large repository takes longer than a local read
    { writes: true, timeoutMs: CHECKOUT_TIMEOUT_MS },
  );
  if (!result.ok) fail(`worktree add ${path}`, result);
  // git names the metadata folder after the worktree's; anything else would be read by no one
  if (!(await hasPath(join(worktreeGitDir(repoDir, path), 'gitdir')))) {
    throw new Error(
      `git worktree add ${path} made no metadata at ${worktreeGitDir(repoDir, path)}`,
    );
  }
};

/*
 * Takes a worktree away whatever state it is in: the folder first (never trusting its .git, which
 * the agent could have rewritten, and read-only folders the agent left in it included,
 * sandbox/removeTree.ts), then git's metadata for every worktree whose folder is gone,
 * then the local branch. Each step is a no-op when already done, so a removal cut short is
 * finished by running it again. Whether anything in it may be lost is the caller's to decide.
 */
const dropWorktree = async (
  repoDir: string,
  path: string,
  branch: string,
  { keepBranch = false }: { keepBranch?: boolean } = {},
): Promise<void> => {
  await removeTree(path);
  if (!(await hasPath(join(repoDir, 'HEAD')))) return;
  const pruned = await bare(repoDir, ['worktree', 'prune'], { writes: true });
  if (!pruned.ok) fail(`worktree prune in ${repoDir}`, pruned);
  // a metadata folder prune left (its gitdir file gone) is removed by hand
  await rm(worktreeGitDir(repoDir, path), { recursive: true, force: true });
  if (keepBranch || (await tipOf(repoDir, `refs/heads/${branch}`)) === null) return;
  const deleted = await bare(repoDir, ['branch', '--quiet', '-D', '--', branch], { writes: true });
  if (!deleted.ok) fail(`branch -D ${branch}`, deleted);
};

// One record of `git status --porcelain=v2 -z`; a rename's record is followed by its old path.
const entryOf = (line: string): { entry: StatusEntry; renamed: boolean } | null => {
  if (line.startsWith('? ')) {
    return {
      entry: { path: line.slice(2), index: '?', tree: '?', conflicted: false },
      renamed: false,
    };
  }
  // fields before the path: 8 on an ordinary change, 9 on a rename, 10 on a conflict
  const before: Record<string, number> = { '1': 8, '2': 9, u: 10 };
  const kind = line.slice(0, 1);
  const count = before[kind];
  if (count === undefined || line[1] !== ' ') return null;
  const parts = line.split(' ');
  const [, codes = '..'] = parts;
  return {
    entry: {
      path: parts.slice(count).join(' '),
      index: codes.slice(0, 1) || '.',
      tree: codes.slice(1, 2) || '.',
      conflicted: kind === 'u',
    },
    renamed: kind === '2',
  };
};

const status = async (repoDir: string, path: string): Promise<WorktreeState> => {
  const out = await localOk({
    repoDir,
    path,
    args: [
      'status',
      '--porcelain=v2',
      '--branch',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=all',
    ],
  });
  const fields = out.toString('utf8').split('\0');
  let head: string | null = null;
  const entries: Array<StatusEntry> = [];
  for (let index = 0; index < fields.length; index += 1) {
    const line = fields[index] ?? '';
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length);
      head = isSha(oid) ? oid : null;
    } else {
      const found = entryOf(line);
      if (found !== null) entries.push(found.entry);
      if (found?.renamed === true) index += 1;
    }
  }
  const merging = await hasPath(join(worktreeGitDir(repoDir, path), 'MERGE_HEAD'));
  return { head, entries, merging };
};

const RANGE: Record<DiffMode, (baseRef: string) => Array<string>> = {
  unstaged: () => [],
  staged: () => ['--cached'],
  base: (baseRef) => [`${baseRef}...HEAD`],
};

const diff = async (
  repoDir: string,
  path: string,
  {
    mode,
    baseRef,
    paths,
    cap,
  }: { mode: DiffMode; baseRef: string; paths: Array<string>; cap: number },
): Promise<Capped> => {
  const result = await local({
    repoDir,
    path,
    args: [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=all',
      '--stat',
      '--patch',
      ...RANGE[mode](baseRef),
      '--',
      ...paths,
    ],
    cap,
  });
  if (!result.ok && !result.overflowed) fail(`diff in ${path}`, result);
  return { text: result.stdout.toString('utf8'), truncated: result.overflowed };
};

/*
 * The last `limit` commits of the worktree's HEAD. -z ends each commit with NUL, which no commit
 * message can hold, so a body holding any other control character cannot split a record; the body is
 * the last field, so a unit separator inside it stays in it. O(limit) time and memory.
 */
const log = async (
  repoDir: string,
  path: string,
  limit: number,
  { bodies = false }: { bodies?: boolean } = {},
): Promise<Array<LogEntry>> => {
  const result = await local({
    repoDir,
    path,
    args: [
      'log',
      '--no-color',
      '-z',
      `--max-count=${Math.max(1, Math.floor(limit))}`,
      `--format=%H%x1f%an%x1f%aI%x1f%s${bodies ? '%x1f%b' : ''}`,
      'HEAD',
      '--',
    ],
  });
  if (result.overflowed) {
    throw new GitError(
      `The messages of those commits are longer than the ${LIST_CAP / 1024 / 1024} MiB the hub reads at once. Ask for fewer commits (a lower limit).`,
      'worktreeFailed',
    );
  }
  if (!result.ok) {
    // a branch with no commit has no log; anything else is a failure, not an empty log
    if (/does not have any commits|bad default revision|unknown revision/.test(result.stderr)) {
      return [];
    }
    fail(`log in ${path}`, result);
  }
  return result.stdout
    .toString('utf8')
    .split('\0')
    .map((record) => record.trim())
    .filter((record) => record !== '')
    .map((record) => {
      const [sha = '', author = '', date = '', subject = '', ...body] = record.split('\x1f');
      return { sha, author, date, subject, body: body.join('\x1f').trim() };
    });
};

const aheadBehind = async (
  repoDir: string,
  path: string,
  ref: string,
): Promise<{ ahead: number; behind: number } | null> => {
  if ((await tipOf(repoDir, ref)) === null) return null;
  const out = await localOk({
    repoDir,
    path,
    args: ['rev-list', '--left-right', '--count', `HEAD...${ref}`, '--'],
  });
  const [ahead = 0, behind = 0] = out.toString('utf8').trim().split(/\s+/).map(Number);
  return { ahead, behind };
};

const headOf = async (repoDir: string, path: string): Promise<string> => {
  const head = (await localOk({ repoDir, path, args: ['rev-parse', '--verify', 'HEAD'] }))
    .toString('utf8')
    .trim();
  if (!isSha(head)) throw new Error(`git in ${path} has no HEAD`);
  return head;
};

const SUBMODULE_REFUSED =
  'The hub does not commit a nested git repository (a submodule) or a .gitmodules change. Remove the nested repository, or commit its files as plain files, then commit again.';

// Refuses a named path that holds a nested repository (a folder with its own .git), before
// anything is staged; one deeper in a named folder is staged as a submodule entry and refused by
// refusedEntries (repoGitInspect.ts).
const refuseNested = async (path: string, paths: Array<string>): Promise<void> => {
  for (const named of paths) {
    const info = await lstat(join(path, named)).catch(() => null);
    if (info?.isDirectory() === true && (await hasPath(join(path, named, '.git')))) {
      throw new GitError(SUBMODULE_REFUSED, 'worktreeFailed');
    }
  }
};

// HEAD of a worktree, or null on a branch with no commit yet.
const localTip = async (repoDir: string, path: string): Promise<string | null> => {
  const result = await local({ repoDir, path, args: ['rev-parse', '--verify', '--quiet', 'HEAD'] });
  const sha = result.stdout.toString('utf8').trim();
  if (result.ok && isSha(sha)) return sha;
  if (!result.timedOut && result.exitCode === 1) return null;
  return fail(`rev-parse HEAD in ${path}`, result);
};

const NOTHING = 'Nothing to commit: none of the paths you named has a change git can stage.';

/*
 * Stages and commits. With no paths named, the tracked changes are listed by a diff that ignores
 * submodules and staged by name, never by `add --update`, which enters a nested repository whatever
 * the settings say. Before committing, any submodule entry the commit's parents lack, and any
 * .gitmodules change, is unstaged again and the commit refused (refusedEntries). A message or
 * trailer with a NUL is refused.
 */
const commit = async (
  repoDir: string,
  path: string,
  input: { message: string; paths: Array<string>; trailers: Array<string>; by: Identity },
): Promise<string> => {
  const { message, paths, trailers, by } = input;
  if ([message, ...trailers].some((text) => text.includes('\0'))) {
    throw new GitError(
      'A commit message or trailer cannot hold a NUL character.',
      'worktreeFailed',
    );
  }
  await refuseNested(path, paths);
  const staging =
    paths.length > 0
      ? paths
      : nulList(
          await localOk({
            repoDir,
            path,
            args: ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', '--'],
          }),
        );
  if (staging.length > 0) {
    await localOk({ repoDir, path, args: ['add', '--', ...staging], writes: true });
  }
  const merging = await hasPath(join(worktreeGitDir(repoDir, path), 'MERGE_HEAD'));
  const hasHead = (await localTip(repoDir, path)) !== null;
  const refused = await refusedEntries(repoDir, path, { staging, merging, hasHead });
  if (refused.length > 0) {
    await localOk({ repoDir, path, args: ['reset', '--quiet', '--', ...refused], writes: true });
    throw new GitError(SUBMODULE_REFUSED, 'worktreeFailed');
  }
  const result = await local({
    repoDir,
    path,
    args: [
      'commit',
      '--quiet',
      '--no-verify',
      '--no-gpg-sign',
      '--no-edit',
      // whitespace keeps a line that starts with # (an issue number) where strip would drop it
      '--cleanup=whitespace',
      '-m',
      message,
      ...trailers.flatMap((trailer) => ['--trailer', trailer]),
    ],
    by,
    writes: true,
  });
  if (!result.ok) {
    // git says this on stdout, at the start of a line
    if (
      /^(nothing (added )?to commit|no changes added to commit)/m.test(
        result.stdout.toString('utf8'),
      )
    ) {
      throw new GitError(NOTHING, 'worktreeFailed');
    }
    fail(`commit in ${path}`, result);
  }
  return headOf(repoDir, path);
};

// The flag and summary porcelain prints for the pushed ref: "<flag>\t<from>:<to>\t<summary>".
const pushLineOf = (stdout: string, branch: string): { flag: string; summary: string } | null => {
  const line = stdout
    .split('\n')
    .find((row) => row.split('\t')[1]?.endsWith(`:refs/heads/${branch}`));
  if (line === undefined) return null;
  const [flag = '', , summary = ''] = line.split('\t');
  return { flag, summary };
};

const push = async (
  remote: Remote,
  repoDir: string,
  { slug, token, sha, branch }: { slug: string; token: string; sha: string; branch: string },
): Promise<PushResult> => {
  if (!isSha(sha)) throw new Error('push takes a 40-hex sha');
  const result = await bare(
    repoDir,
    [
      'push',
      '--porcelain',
      '--no-verify',
      '--',
      remoteUrl(remote, slug),
      `${sha}:refs/heads/${branch}`,
    ],
    { network: { remote, slug, token } },
  );
  const line = pushLineOf(result.stdout.toString('utf8'), branch);
  if (result.ok && line !== null && line.flag !== '!') {
    // the push landed: the branch on GitHub is this commit now, as the next fetch would say
    const tracked = await bare(repoDir, ['update-ref', remoteRef(branch), sha], { writes: true });
    if (!tracked.ok) fail(`update-ref ${remoteRef(branch)}`, tracked);
    return { state: line.flag === '=' ? 'upToDate' : 'pushed' };
  }
  if (line?.flag === '!' || /\[(remote )?rejected\]/.test(result.stderr)) {
    const why = /\(([^)]*)\)/.exec(line?.summary ?? result.stderr)?.[1] ?? 'rejected';
    return {
      state: 'rejected',
      reason: why,
      diverged: /non-fast-forward|fetch first|stale info/.test(why),
    };
  }
  return fail(`push to ${slug}`, result, { token, remote: true });
};

const conflictsOf = async (repoDir: string, path: string): Promise<Array<string>> =>
  nulList(
    await localOk({
      repoDir,
      path,
      args: ['diff', '--name-only', '-z', '--diff-filter=U', '--ignore-submodules=all', '--'],
    }),
  );

const merge = async (
  repoDir: string,
  path: string,
  { base, baseRef: target, by }: { base: string; baseRef: string; by: Identity },
): Promise<SyncResult> => {
  const apart = await aheadBehind(repoDir, path, target);
  if (apart === null) {
    throw new GitError(`The base branch ${base} is not in the hub's repository.`, 'worktreeFailed');
  }
  if (apart.behind === 0) return { state: 'upToDate', head: await headOf(repoDir, path) };
  if (apart.ahead === 0) {
    await localOk({
      repoDir,
      path,
      args: ['merge', '--quiet', '--ff-only', '--no-verify', target],
      by,
      writes: true,
    });
    return { state: 'fastForward', head: await headOf(repoDir, path) };
  }
  const result = await local({
    repoDir,
    path,
    args: [
      'merge',
      '--quiet',
      '--no-ff',
      '--no-edit',
      '--no-verify',
      '-m',
      `Merge ${base} into this branch`,
      target,
    ],
    by,
    writes: true,
  });
  if (result.ok) return { state: 'merged', head: await headOf(repoDir, path) };
  const paths = await conflictsOf(repoDir, path);
  if (paths.length > 0) return { state: 'conflicts', paths };
  return fail(`merge in ${path}`, result);
};

const abortMerge = async (repoDir: string, path: string): Promise<void> => {
  await localOk({ repoDir, path, args: ['merge', '--abort'], writes: true });
};

export const createRepoGit = (options: RepoGitOptions = {}): RepoGit => {
  const remote: Remote = {
    base: options.remoteBase ?? 'https://github.com',
    transports: options.allowProtocol ?? 'https',
  };
  const methods: RepoGit = {
    ensureRepo,
    fetch: async (repoDir, slug, token) => fetchAll(remote, repoDir, { slug, token }),
    learnRemoteHead: async (repoDir, slug, token) =>
      hubRepo.learnRemoteHead(remote, repoDir, { slug, token }),
    dropRemoteRefs: hubRepo.dropRemoteRefs,
    markUnpublished: hubRepo.markUnpublished,
    clearUnpublished: hubRepo.clearUnpublished,
    remoteDefault: hubRepo.remoteDefault,
    mergeBase: hubRepo.mergeBase,
    localDefault: hubRepo.localDefault,
    setLocalDefault: hubRepo.setLocalDefault,
    isCheckedOut: hubRepo.isCheckedOut,
    addDetached: hubRepo.addDetached,
    checkoutDetached: hubRepo.checkoutDetached,
    checkoutTip: hubRepo.checkoutTip,
    changedPaths: hubRepo.changedPaths,
    mergeInto: hubRepo.mergeInto,
    commitChanges: hubRepo.commitChanges,
    advanceBranch: hubRepo.advanceBranch,
    createBranch: hubRepo.createBranch,
    deleteBranchAt: hubRepo.deleteBranchAt,
    commitFolder: hubRepo.commitFolder,
    refsUnder: hubRepo.refsUnder,
    countBeyond: hubRepo.countBeyond,
    importRefs: hubRepo.importRefs,
    remoteTip: async (repoDir, branch) => tipOf(repoDir, remoteRef(branch)),
    tipOf,
    isAncestor,
    countNotIn,
    addWorktree: async (repoDir, path, branch, startRef) =>
      addWorktree(repoDir, { path, branch, startRef }),
    dropWorktree,
    status,
    diff,
    log,
    commitInfo,
    commitDiff,
    aheadBehind,
    commit,
    push: async (repoDir, input) => push(remote, repoDir, input),
    merge,
    abortMerge,
    markersIn,
    fingerprint: async (repoDir, path, unpushed) =>
      fingerprintOf(repoDir, path, {
        entries: (await status(repoDir, path)).entries,
        head: await localTip(repoDir, path),
        unpushed,
      }),
    commitsNotIn,
    refClash,
  };
  return options.runner === undefined ? methods : withRunner(methods, options.runner);
};

// What the hub runs: https only, github.com only.
export const repoGit: RepoGit = createRepoGit();
