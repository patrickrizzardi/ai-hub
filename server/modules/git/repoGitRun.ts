import { AsyncLocalStorage } from 'node:async_hooks';
import { constants } from 'node:fs';
import { lstat, open, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { GitError } from './errors';
import { baseEnv, configEnv, isSha, run, scrub } from './git';
import type { GitConfigEntry, GitResult, SpawnSpec } from './git';
import { lowerBackgroundGit } from './priority';
import { cutAfter } from '../clipText';

/*
 * How repoGit.ts runs one git (repoGit.ts says why each rule is there): the hardened environment
 * and command-line settings, the check of the repository's config before every run, the scoped
 * token header, what a failure tells the agent, and the clean-up of lock files a stopped git left.
 */

export const LOCAL_TIMEOUT_MS = 30_000;
export const REMOTE_TIMEOUT_MS = 5 * 60_000;
// what a status, a log or a list may print before it is cut off
export const LIST_CAP = 1024 * 1024;
// What a read of a worktree that must be whole may print (localOk: status, the staged listing, an
// index read): 8 MiB holds about 100,000 changed paths where LIST_CAP held about 15,000, so a
// worktree with an untracked node_modules still reads. Memory cost is this much per read at worst.
// The agent's answer stays under the tools' 60,000-character cap whatever this is, because every
// answer passes capped() (sessions/hubGitContext.ts).
export const WORKTREE_READ_CAP = 8 * 1024 * 1024;

// The keys a hub-made repository's config may hold: what `git init --bare` writes, and nothing
// that runs a program or reads another file. The one address is remote.origin.url, which the hub
// writes for a project on GitHub (hubRepo.ts setOriginUrl) so an agent's read-only git has an
// origin; no hub run reads it, each is handed its address, and GIT_ALLOW_PROTOCOL bounds any.
const SAFE_KEYS = new Set([
  'core.repositoryformatversion',
  'core.filemode',
  'core.bare',
  'core.logallrefupdates',
  'core.ignorecase',
  'core.precomposeunicode',
  'core.symlinks',
  'remote.origin.url',
]);

// Settings on every run, at command-line rank, so no file can turn them back on. The submodule
// ones keep git out of a nested repository an agent made in its worktree: diffing or staging one
// would otherwise run git inside it, under that repository's own config (filters included).
export const HARDENED: ReadonlyArray<GitConfigEntry> = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['core.untrackedCache', 'false'],
  ['core.sshCommand', 'false'],
  ['core.askPass', ''],
  ['credential.helper', ''],
  ['core.pager', 'cat'],
  ['core.editor', 'false'],
  ['sequence.editor', 'false'],
  ['core.attributesFile', '/dev/null'],
  ['core.alternateRefsCommand', ''],
  ['core.gitProxy', ''],
  ['diff.external', ''],
  ['diff.ignoreSubmodules', 'all'],
  ['status.submoduleSummary', 'false'],
  ['commit.gpgSign', 'false'],
  ['tag.gpgSign', 'false'],
  ['merge.verifySignatures', 'false'],
  ['http.proxy', ''],
  ['http.sslVerify', 'true'],
  ['http.followRedirects', 'false'],
  // a transfer slower than 1 KB/s for a minute is stopped rather than holding the project's lock
  ['http.lowSpeedLimit', '1000'],
  ['http.lowSpeedTime', '60'],
  ['submodule.recurse', 'false'],
  ['fetch.recurseSubmodules', 'false'],
  ['push.recurseSubmodules', 'no'],
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
];

// Who a commit is by: the agent, under a stable address of the hub's that receives no mail.
export interface Identity {
  name: string;
  email: string;
}

// Where github.com is and which transports a fetch or push may use, fixed when the git is built.
export interface Remote {
  base: string;
  transports: string;
}

// What spawns one git: git.ts run, or the runner a repoGit was built with (createRepoGit's
// `runner`, a test's way to answer for git), which holds for every call made through that repoGit.
export type Runner = (spec: SpawnSpec) => Promise<GitResult>;
export const runnerScope = new AsyncLocalStorage<Runner>();
export const spawnGit: Runner = async (spec) => {
  const prefix = lowerBackgroundGit(spec.prefix);
  return (runnerScope.getStore() ?? run)(prefix === undefined ? spec : { ...spec, prefix });
};

// Every method of `methods`, each call (and every git it runs) spawned by `runner`.
export const withRunner = <T extends object>(methods: T, runner: Runner): T =>
  Object.fromEntries(
    Object.entries(methods).map(([name, method]) => [
      name,
      async (...args: Array<unknown>): Promise<unknown> =>
        runnerScope.run(runner, async () =>
          (method as (...a: Array<unknown>) => Promise<unknown>)(...args),
        ),
    ]),
  ) as T;

export const OPERATION_FAILED = 'git could not do that in your worktree';
const REMOTE_FAILED =
  "GitHub refused the request or could not be reached. Check that the owner's GitHub token can read and write this repository's contents.";
const REFUSED =
  'The hub will not run git in this repository: its configuration or layout holds something the hub never wrote. The owner has to look at it.';

export const hasPath = async (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

export const hasRepo = async (repoDir: string): Promise<boolean> => hasPath(join(repoDir, 'HEAD'));

// The metadata folder of a worktree: named by git after the worktree's folder, a hub uuid.
export const worktreeGitDir = (repoDir: string, path: string): string =>
  join(repoDir, 'worktrees', basename(path));

export const remoteRef = (branch: string): string => `refs/remotes/origin/${branch}`;

export const remoteUrl = (remote: Remote, slug: string): string => `${remote.base}/${slug}.git`;

// What one run is: the repository (and work tree) it names, whether it may reach GitHub, with whose
// token, and who it commits as. indexFile names an index of the hub's own (a commit made from a
// folder that is not a worktree); localSource lets a fetch read another repository on this disk
// (the file transport), for the conversion's import from a repository the hub checked first
// (projects/convert.ts); extraConfig adds command-line settings after the hardened ones.
interface RunScope {
  gitDir: string;
  workTree?: string;
  network?: { remote: Remote; slug: string; token: string };
  by?: Identity;
  indexFile?: string;
  localSource?: boolean;
  extraConfig?: ReadonlyArray<GitConfigEntry>;
}

const authHeader = (token: string): string =>
  `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

const transportsOf = ({ network, localSource }: RunScope): string => {
  if (network !== undefined) return network.remote.transports;
  return localSource === true ? 'file' : '';
};

const envOf = (scope: RunScope): Record<string, string> => {
  const { gitDir, workTree, network, by, indexFile, extraConfig = [] } = scope;
  return {
    ...baseEnv({ allowProtocol: transportsOf(scope) }),
    GIT_DIR: gitDir,
    ...(workTree === undefined ? {} : { GIT_WORK_TREE: workTree }),
    ...(indexFile === undefined ? {} : { GIT_INDEX_FILE: indexFile }),
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_LITERAL_PATHSPECS: '1',
    // a read takes no lock, so only the writes (one at a time per project) ever hold one
    GIT_OPTIONAL_LOCKS: '0',
    GIT_EDITOR: 'false',
    GIT_SEQUENCE_EDITOR: 'false',
    GIT_PAGER: 'cat',
    GIT_SSH_COMMAND: 'false',
    GIT_ASKPASS: 'false',
    ...(by === undefined
      ? {}
      : {
          GIT_AUTHOR_NAME: by.name,
          GIT_AUTHOR_EMAIL: by.email,
          GIT_COMMITTER_NAME: by.name,
          GIT_COMMITTER_EMAIL: by.email,
        }),
    ...configEnv([
      ...HARDENED,
      ...(network === undefined
        ? []
        : ([
            [
              `http.${remoteUrl(network.remote, network.slug)}.extraheader`,
              authHeader(network.token),
            ],
          ] as const)),
      ...extraConfig,
    ]),
  };
};

// What a failed local git said, in the words the agent reads. Matched on stderr only, at the start
// of git's own "error:" / "fatal:" / "hint:" lines, so a file named unmerged.ts or diverge.ts in a
// path list never matches.
const EXPLAINED: ReadonlyArray<[RegExp, string]> = [
  [
    /^(error|fatal): (Merging is not possible|You have not concluded your merge|.*needs merge$|Committing is not possible because you have unmerged files)/im,
    'A merge is in progress with unresolved conflicts: resolve the conflicted files and git_commit them, or call git_sync with abort: true.',
  ],
  [
    /^The following paths are ignored by one of your \.gitignore files/m,
    'A path you named is ignored by .gitignore, so git will not stage it.',
  ],
  [
    /^(error|fatal): cannot lock ref '[^']+': '[^']+' exists; cannot create '[^']+'/m,
    'A branch name clashes with another: one is a folder of the other (like fix and fix/login). Pick a branch name that is neither.',
  ],
  [
    /^(error|fatal): (Unable to create '[^']+\.lock'|cannot lock ref)/m,
    'Another git operation holds a lock in your repository. Try again in a moment.',
  ],
  [
    /^(error|fatal): (Not possible to fast-forward|.*non-fast-forward)/im,
    'Your branch and the branch on GitHub have diverged: run git_sync to bring the base in, then try again.',
  ],
  [
    /^(error|fatal): pathspec '[^']*' did not match any files/m,
    'A path you named matches no file in your worktree.',
  ],
];

// git's own first error line, which says why where nothing above matches (a sync that would
// overwrite an untracked file names it), cut short.
const ownWords = (stderr: string): string | null => {
  const lines = stderr.split('\n');
  const at = lines.findIndex((line) => /^(error|fatal): /.test(line));
  if (at === -1) return null;
  const said = lines
    .slice(at, at + 6)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('hint:'))
    .join(' ');
  return cutAfter(said, 400, '...');
};

export const explainFailure = (result: GitResult): string => {
  if (result.timedOut) return 'git took too long and was stopped. Try again.';
  const known = EXPLAINED.find(([pattern]) => pattern.test(result.stderr))?.[1];
  if (known !== undefined) return known;
  const said = ownWords(result.stderr);
  return said === null ? OPERATION_FAILED : `${OPERATION_FAILED}. git says: ${said}`;
};

// Logs a failure with the token scrubbed and throws the caller-safe error.
export const fail = (
  what: string,
  result: GitResult,
  { token = '', remote = false }: { token?: string; remote?: boolean } = {},
): never => {
  const why = result.timedOut ? 'timed out' : scrub(result.stderr, token).trim();
  console.error(`git ${what} failed: ${why}`);
  if (remote) throw new GitError(REMOTE_FAILED, 'remoteFailed');
  const text = explainFailure(result);
  const said = ownWords(result.stderr);
  // git's own words, when explainFailure quoted them, are marked for the agent's fence
  const quote =
    said !== null && text.endsWith(`git says: ${said}`)
      ? { text: said, at: text.length - said.length }
      : null;
  throw new GitError(text, 'worktreeFailed', quote);
};

// Every key in `config`, read by git from its stdin with includes off, so git lists exactly the
// bytes the caller hashed and no other read of the file can differ. GIT_DIR is named and the run
// is in the repository, so git never looks for a repository around the hub's own working directory.
const listKeys = async (repoDir: string, config: Buffer): Promise<GitResult> =>
  spawnGit({
    args: ['config', '--file', '-', '--no-includes', '--null', '--name-only', '--list'],
    cwd: repoDir,
    env: { ...baseEnv({ allowProtocol: '' }), GIT_DIR: repoDir },
    timeoutMs: LOCAL_TIMEOUT_MS,
    stdoutCap: LIST_CAP,
    stdin: config,
  });

/*
 * The config files checkRepo has found safe, by the sha256 of their bytes. git lists the keys of
 * the very bytes that were hashed (they go to git's stdin), and includes are off, so nothing
 * outside those bytes counts: a check of a config whose bytes are already known safe skips the git
 * that lists them, and every hub git ran two processes before. Bounded: past the cap the set is
 * emptied and each file is listed once more.
 */
const safeConfigs = new Set<string>();
const SAFE_CONFIGS_CAP = 1024;
// far above any real config (git init writes under 200 bytes); a bigger file is not the hub's
export const CONFIG_READ_CAP = 1024 * 1024;

/*
 * The bytes of the config, or the reason they cannot be trusted as one. O_NOFOLLOW refuses a
 * symlink, O_NONBLOCK keeps the open of a FIFO from waiting for a writer, and the regular-file
 * check is on the opened handle (not a separate lstat), so the file cannot be swapped for a FIFO
 * or a device between the check and the read. O(CONFIG_READ_CAP) time and memory.
 */
const readConfig = async (file: string): Promise<{ bytes: Buffer } | { refusal: string }> => {
  // the flags are distinct bits, so their sum is their union (the lint bans the bitwise or)
  const flags = constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK;
  const handle = await open(file, flags).catch((err: unknown) => err as Error);
  if (handle instanceof Error) {
    return { refusal: `its config could not be opened: ${handle.message}` };
  }
  try {
    if (!(await handle.stat()).isFile()) return { refusal: `${file} is not a regular file` };
    const buffer = Buffer.alloc(CONFIG_READ_CAP + 1);
    // one read may return less than the file holds (a network or FUSE mount, a signal), and a
    // part of the file hashed and listed as the whole would be a wrong result: read to the end
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > CONFIG_READ_CAP) {
      return { refusal: `${file} is larger than ${CONFIG_READ_CAP} bytes` };
    }
    return { bytes: buffer.subarray(0, total) };
  } catch (err) {
    return { refusal: `its config could not be read: ${(err as Error).message}` };
  } finally {
    await handle.close();
  }
};

/*
 * The repository's own layout and config, checked before anything runs in it: no alternates or
 * commondir at its root, and only SAFE_KEYS in its config, listed with includes off, so an include
 * is a key like any other. A worktree's config.worktree is read by git only under
 * extensions.worktreeConfig, a key outside SAFE_KEYS, so refusing the config covers it.
 */
export const checkRepo = async (repoDir: string): Promise<void> => {
  const refused = (why: string): never => {
    console.error(`git in ${repoDir} refused: ${why}`);
    throw new GitError(REFUSED, 'repoRefused');
  };
  for (const pointer of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates']) {
    if (await hasPath(join(repoDir, pointer))) refused(`${pointer} is there`);
  }
  const file = join(repoDir, 'config');
  const read = await readConfig(file);
  if ('refusal' in read) return refused(read.refusal);
  const digest = new Bun.CryptoHasher('sha256').update(read.bytes).digest('hex');
  if (safeConfigs.has(digest)) return;
  const result = await listKeys(repoDir, read.bytes);
  if (!result.ok) refused(`its config could not be read: ${result.stderr.trim()}`);
  const unsafe = result.stdout
    .toString('utf8')
    .split('\0')
    .filter((key) => key !== '' && !SAFE_KEYS.has(key.toLowerCase()));
  if (unsafe.length > 0) refused(`${file} sets ${unsafe.join(', ')}`);
  if (safeConfigs.size >= SAFE_CONFIGS_CAP) safeConfigs.clear();
  safeConfigs.add(digest);
};

// The .lock files under `dir` (recursively when `deep`), with their change times.
const locksIn = async (
  dir: string,
  deep: boolean,
): Promise<Array<{ path: string; mtimeMs: number }>> => {
  const entries = await readdir(dir, { withFileTypes: true, recursive: deep }).catch(() => []);
  const found: Array<{ path: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.lock')) continue;
    const path = join(entry.parentPath, entry.name);
    const info = await lstat(path).catch(() => null);
    if (info !== null) found.push({ path, mtimeMs: info.mtimeMs });
  }
  return found;
};

/*
 * After a write git was stopped at its timeout: the lock files it may have left (the repository's
 * own, its refs', and the worktree's index lock). Safe only because writes run one at a time per
 * project under its lock (worktrees/lock.ts) and reads take no lock: any lock there now is the
 * stopped git's, or an even older one's. The sandbox mounts the repository read-only and could
 * never clear them.
 */
export const clearStaleLocks = async (repoDir: string, gitDir: string): Promise<void> => {
  const locks = [
    ...(await locksIn(repoDir, false)),
    ...(await locksIn(join(repoDir, 'refs'), true)),
    ...(gitDir === repoDir ? [] : await locksIn(gitDir, false)),
  ];
  for (const lock of locks) {
    console.warn(`Removing ${lock.path}, left by a git the hub stopped`);
    await rm(lock.path, { force: true });
  }
};

interface LocalRun {
  repoDir: string;
  path: string;
  args: Array<string>;
  by?: Identity;
  cap?: number;
  // the run may write the repository: a stopped one has its stale locks cleared
  writes?: boolean;
  // longer than a local read's limit (a checkout of a large tree)
  timeoutMs?: number;
}

const finished = async (
  result: GitResult,
  { repoDir, gitDir, writes }: { repoDir: string; gitDir: string; writes: boolean },
): Promise<GitResult> => {
  if (result.timedOut && writes) await clearStaleLocks(repoDir, gitDir);
  return result;
};

// A local git in the worktree: checked repository, hardened env, no transport.
export const local = async ({
  repoDir,
  path,
  args,
  by,
  cap = LIST_CAP,
  writes = false,
  timeoutMs = LOCAL_TIMEOUT_MS,
}: LocalRun): Promise<GitResult> => {
  const gitDir = worktreeGitDir(repoDir, path);
  await checkRepo(repoDir);
  const result = await spawnGit({
    args,
    cwd: path,
    env: envOf({ gitDir, workTree: path, ...(by === undefined ? {} : { by }) }),
    timeoutMs,
    stdoutCap: cap,
  });
  return finished(result, { repoDir, gitDir, writes });
};

// The same, its output when it succeeds, and a GitError when it fails or says more than its cap:
// a list cut short would undercount what a worktree holds.
export const localOk = async (spec: LocalRun): Promise<Buffer> => {
  const result = await local({ ...spec, cap: spec.cap ?? WORKTREE_READ_CAP });
  if (result.overflowed) {
    throw new GitError(
      'Your worktree has more changes than the hub reads at once, so it cannot say what they are. Commit or remove some first.',
      'worktreeFailed',
    );
  }
  if (!result.ok) fail(`${spec.args[0] ?? ''} in ${spec.path}`, result);
  return result.stdout;
};

// What a bare run may add to its scope (RunScope says what each is for).
export type BareScope = Pick<
  RunScope,
  'network' | 'by' | 'workTree' | 'indexFile' | 'localSource' | 'extraConfig'
>;

// A git on the bare repository itself (no work tree unless `workTree` names a folder the hub
// commits from), reaching GitHub only when `network` is given.
export const bare = async (
  repoDir: string,
  args: Array<string>,
  {
    writes = false,
    timeoutMs,
    cap = LIST_CAP,
    ...scope
  }: BareScope & { writes?: boolean; timeoutMs?: number; cap?: number } = {},
): Promise<GitResult> => {
  await checkRepo(repoDir);
  const { network } = scope;
  const result = await spawnGit({
    args,
    cwd: scope.workTree ?? repoDir,
    env: envOf({ gitDir: repoDir, ...scope }),
    timeoutMs: timeoutMs ?? (network === undefined ? LOCAL_TIMEOUT_MS : REMOTE_TIMEOUT_MS),
    stdoutCap: cap,
  });
  return finished(result, { repoDir, gitDir: repoDir, writes });
};

// The commit a ref or sha names, or null when there is none. git failing to say (a timeout, a
// broken repository) throws: that is not "there is none", and a removal must not read it so.
export const tipOf = async (repoDir: string, ref: string): Promise<string | null> => {
  const result = await bare(repoDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const sha = result.stdout.toString('utf8').trim();
  if (result.ok && isSha(sha)) return sha;
  // --quiet --verify: exit 1 with nothing on stderr is a ref or object that is not there
  if (!result.timedOut && result.exitCode === 1 && result.stderr.trim() === '') return null;
  return fail(`rev-parse ${ref} in ${repoDir}`, result);
};
