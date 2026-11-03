import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GitError } from './errors';

/*
 * The only place the hub runs git, and what owns how it is run: the argv spawn, the environment
 * the process gets, the transport it may use, the time it may take, the GitHub credential, and
 * what is logged when it fails. Four operations: init a repository in a directory that exists,
 * clone a GitHub repository into a directory that does not, and two local reads of a workspace:
 * the commit its main branch points at (mainTip), and the paths that differ between two commits
 * (changedPaths); and the tree of the workspace as it is on disk (workingTree), which writes only
 * into a scratch directory of its own and, when asked, a frozen copy of that tree's files. Each is
 * an argv array handed to Bun.spawn, never a shell, so no input is ever parsed as a command line.
 *
 * What a clone is allowed to do is fixed here and nothing a caller passes can change it:
 *  - The process gets a clean environment (PATH and the git settings below), not the hub's, so the
 *    hub's secrets are not in it, and no system or user git config is read.
 *  - GIT_ALLOW_PROTOCOL is https only, so a file://, ext:: or git:// address cannot run or read
 *    anything even if one got past the caller's validation.
 *  - GIT_TERMINAL_PROMPT=0: a missing or rejected credential fails at once instead of waiting for
 *    someone to type.
 *  - The address follows `--`, so it can never be read as an option.
 *  - A hard timeout kills the process.
 *
 * What a read is allowed to do is fixed the same way, and tighter:
 *  - No transport at all (GIT_ALLOW_PROTOCOL empty, GIT_NO_LAZY_FETCH), so a read never touches
 *    the network, not even a partial clone's fetch of a missing object. Nothing here fetches:
 *    a read sees only what is in the workspace on disk.
 *  - The repository is the workspace's own: <directory>/.git must be a real directory with no
 *    commondir and no alternates, and is named outright (GIT_DIR), so a `gitdir:` file, a symlink,
 *    a linked worktree's pointer or a borrowed object store cannot send a read to another
 *    repository, and a folder that is not a repository fails instead of reading one above it.
 *  - Settings in the workspace's own .git/config that would run a program are overridden
 *    (core.fsmonitor, core.hooksPath), no external diff or textconv runs, and no lock is taken.
 *  - A sha is checked to be 40 hex digits before it reaches git, and changedPaths' revisions are
 *    followed by `--`, so no value from a database row can be read as an option. mainTip passes
 *    git only refs it builds as refs/heads/<name>, which cannot start with a dash.
 *  - A hard timeout kills the process, output is capped (a diff at 4 MiB and 20,000 paths, cut
 *    short and marked incomplete past that), and it is parsed (a sha, a NUL-separated path list),
 *    never handed on as text. A failure logs git's message and throws a GitError with fixed
 *    text.
 *
 * What naming the working tree is allowed to do (workingTree, the tree an acceptance check run
 * checked), on top of a read's limits:
 *  - Nothing in the workspace is written, its .git included: git runs against a scratch repository
 *    (GIT_DIR) with a scratch index (GIT_INDEX_FILE) and stores every object it hashes there, and
 *    reads the workspace's own objects as an alternate. The worker's index and branch are untouched.
 *  - The workspace's .git/config is never read, since the scratch repository's config is the one in
 *    force, and it is empty: a clean or smudge filter, fsmonitor or hook the workspace's config
 *    names (which its agent can write) never runs here. The workspace's .gitignore files and
 *    .git/info/exclude still decide what is left out; the exclude file only when it is a regular
 *    file (opened without following a symlink, up to EXCLUDE_MAX_BYTES), and from a copy in the
 *    scratch directory, so a link cannot have the hub read some other file as its patterns.
 *  - The tree is HEAD's tree with every change on disk added (`add -A`, untracked files included,
 *    ignored ones not), so the same files always name the same tree.
 *  - Asked for a copy, it writes that tree's files from the scratch index into the directory given
 *    (checkout-index), so what a check then runs against is the named tree and nothing else: no
 *    ignored file, and no edit made in the workspace after the tree was named.
 *
 * The address is the caller's to validate: this module does not check that it names a GitHub
 * repository (shared/validation/Project.ts does that for projects).
 *
 * The GitHub token (GITHUB_TOKEN) is sent as an Authorization header scoped to https://github.com/
 * through git's GIT_CONFIG_* environment variables. That keeps it out of the argument list (visible
 * in the process table), out of the clone's .git/config (the usual `https://token@github.com/...`
 * address writes it there in plain text) and out of anything the caller stores. It exists in the
 * git process's environment for the length of the clone and nowhere else.
 *
 * git's output can echo addresses and headers, so a failure is logged with the token scrubbed and
 * the caller gets a GitError with fixed text (errors.ts).
 */

const CLONE_TIMEOUT_MS = 5 * 60_000;
const INIT_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 10_000;

// The tree with nothing in it, which git knows without it being stored: the "since" of a branch
// that has no commit yet, so its first commit's paths all count as changed.
export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const SHA = /^[0-9a-f]{40}$/;

export const isSha = (value: string): boolean => SHA.test(value);

// One extra git config entry, as GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n.
export type GitConfigEntry = readonly [key: string, value: string];

/*
 * Only code that builds its own Git can pass these; the `git` the hub uses is built with none. They
 * exist so a test can point github.com at a local fixture repository and allow the transport that
 * needs, through the same clone path production runs. No environment variable, setting or request
 * field reaches them.
 */
export interface GitOptions {
  allowProtocol?: string;
  extraConfig?: ReadonlyArray<GitConfigEntry>;
}

export interface Git {
  // `git init` in a directory that already exists; local only, no remote
  init: (directory: string) => Promise<void>;
  // clones a validated GitHub address into a directory that does not exist yet
  clone: (githubUrl: string, directory: string) => Promise<void>;
  // the sha the repository's main branch points at, or null when that branch has no commit yet.
  // Main is the branch origin/HEAD names when the clone has one, else main, else master, else the
  // branch HEAD is on.
  mainTip: (directory: string) => Promise<string | null>;
  // the repository-relative paths that differ between two commits (or the empty tree), renames
  // listed as both their old and new path; capped (4 MiB of output, 20,000 paths), and `complete`
  // is false when the list was cut short
  changedPaths: (directory: string, from: string, to: string) => Promise<ChangedPaths>;
  // the tree sha of the workspace as it is on disk: HEAD's tree (or none, before the first commit)
  // with every change added, untracked files included and ignored ones not; with `copyTo`, an
  // empty directory, that tree's files are written there too
  workingTree: (directory: string, copyTo?: string) => Promise<string>;
}

export interface ChangedPaths {
  paths: Array<string>;
  complete: boolean;
}

interface SpawnSpec {
  args: Array<string>;
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
  // keep stdout (a read's answer), up to this many bytes, instead of discarding it; past the cap
  // the process is killed and the result says it overflowed
  stdoutCap?: number;
}

const configEnv = (entries: ReadonlyArray<GitConfigEntry>): Record<string, string> => {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
};

// Every spawned git starts from this and nothing else.
const baseEnv = (options: GitOptions): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '',
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: options.allowProtocol ?? 'https',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
});

// Removes the token, and the base64 form of it that travels in the header, from text about to be
// logged.
const scrub = (text: string, token: string | undefined): string => {
  if (token === undefined || token === '') return text;
  const header = Buffer.from(`x-access-token:${token}`).toString('base64');
  return text.replaceAll(token, '***').replaceAll(header, '***');
};

interface GitResult {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  stdout: Buffer;
  // stdout passed its cap: the process was killed and stdout holds the first `cap` bytes
  overflowed: boolean;
  stderr: string;
}

// Reads a stream up to `cap` bytes; past it, calls `stop` and keeps only the first `cap` bytes.
const readCapped = async (
  stream: ReadableStream<Uint8Array>,
  cap: number,
  stop: () => void,
): Promise<{ bytes: Buffer; overflowed: boolean }> => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks), overflowed: false };
    if (size + value.byteLength > cap) {
      chunks.push(value.subarray(0, cap - size));
      stop();
      await reader.cancel();
      return { bytes: Buffer.concat(chunks), overflowed: true };
    }
    chunks.push(value);
    size += value.byteLength;
  }
};

const run = async ({ args, cwd, env, timeoutMs, stdoutCap }: SpawnSpec): Promise<GitResult> => {
  const child = Bun.spawn(['git', ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env,
    stdin: 'ignore',
    stdout: stdoutCap === undefined ? 'ignore' : 'pipe',
    stderr: 'pipe',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  const [out, stderr, exitCode] = await Promise.all([
    child.stdout instanceof ReadableStream
      ? readCapped(child.stdout, stdoutCap ?? 0, () => {
          child.kill('SIGKILL');
        })
      : { bytes: Buffer.alloc(0), overflowed: false },
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    ok: exitCode === 0 && !out.overflowed,
    exitCode,
    timedOut: child.signalCode !== null && !out.overflowed,
    stdout: out.bytes,
    overflowed: out.overflowed,
    stderr,
  };
};

const READ_FAILED = "Could not read the project's workspace";

// The most a diff may print, and the most paths it may list; past either the list is cut short and
// says so (changedPaths `complete: false`).
const DIFF_MAX_BYTES = 4 * 1024 * 1024;
const DIFF_MAX_PATHS = 20_000;
// A sha or a ref name and a newline.
const SMALL_READ_BYTES = 4096;

// The workspace's own repository, and only it: <directory>/.git must be a real directory (not a
// `gitdir:` file or a symlink pointing elsewhere), with no commondir (a linked worktree's pointer
// to another repository) and no alternates (object stores borrowed from elsewhere).
const ownGitDir = async (directory: string): Promise<string> => {
  const gitDir = join(resolve(directory), '.git');
  const refused = (why: string): GitError => {
    console.error(`git read in ${directory} refused: ${why}`);
    return new GitError(READ_FAILED, 'readFailed');
  };
  let isDirectory = false;
  try {
    isDirectory = (await lstat(gitDir)).isDirectory();
  } catch {
    throw refused('no .git directory');
  }
  if (!isDirectory) throw refused('.git is not a directory');
  for (const pointer of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates']) {
    const there = await lstat(join(gitDir, pointer)).then(
      () => true,
      () => false,
    );
    if (there) throw refused(`.git/${pointer} points at another repository`);
  }
  return gitDir;
};

// What every read runs with: no transport, the workspace's own .git named outright (so nothing is
// discovered elsewhere), nothing from the repository's own config that runs a program, no lock.
const readEnv = (gitDir: string): Record<string, string> => ({
  ...baseEnv({}),
  GIT_ALLOW_PROTOCOL: '',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_DIR: gitDir,
  ...configEnv([
    ['core.fsmonitor', 'false'],
    ['core.hooksPath', '/dev/null'],
  ]),
});

interface ReadResult {
  out: Buffer;
  overflowed: boolean;
}

// Runs a read in `directory` against its own .git (ownGitDir). Exit 1 is git's "not there" for the
// reads below and answers null; an output past `cap` answers what fit, marked overflowed; any other
// failure is logged and thrown as a GitError.
const read = async (
  directory: string,
  gitDir: string,
  args: Array<string>,
  cap = SMALL_READ_BYTES,
): Promise<ReadResult | null> => {
  const result = await run({
    args,
    cwd: directory,
    env: readEnv(gitDir),
    timeoutMs: READ_TIMEOUT_MS,
    stdoutCap: cap,
  });
  if (result.ok || result.overflowed) return { out: result.stdout, overflowed: result.overflowed };
  if (!result.timedOut && result.exitCode === 1) return null;
  const why = result.timedOut ? 'timed out' : result.stderr.trim();
  console.error(`git ${args[0] ?? ''} in ${directory} failed: ${why}`);
  throw new GitError(READ_FAILED, 'readFailed');
};

// A one-line answer (a sha, a ref), or null when git says there is none.
const readLine = async (
  directory: string,
  gitDir: string,
  args: Array<string>,
): Promise<string | null> => {
  const result = await read(directory, gitDir, args);
  if (result === null) return null;
  if (result.overflowed) throw new GitError(READ_FAILED, 'readFailed');
  return result.out.toString('utf8').trim();
};

const BRANCH_REF = /^refs\/heads\/[^\s\0]+$/;

// The sha `ref` points at as a commit, or null when there is none.
const commitOf = async (directory: string, gitDir: string, ref: string): Promise<string | null> => {
  const sha = await readLine(directory, gitDir, [
    'rev-parse',
    '--verify',
    '--quiet',
    `${ref}^{commit}`,
  ]);
  if (sha === null) return null;
  if (!isSha(sha)) throw new GitError(READ_FAILED, 'readFailed');
  return sha;
};

const mainTip = async (directory: string): Promise<string | null> => {
  const gitDir = await ownGitDir(directory);
  const origin = await readLine(directory, gitDir, [
    'symbolic-ref',
    '--quiet',
    'refs/remotes/origin/HEAD',
  ]);
  const originBranch = origin?.replace(/^refs\/remotes\/origin\//, 'refs/heads/');
  const head = await readLine(directory, gitDir, ['symbolic-ref', '--quiet', 'HEAD']);
  const candidates = [originBranch, 'refs/heads/main', 'refs/heads/master', head];
  for (const ref of candidates) {
    if (ref === undefined || ref === null || !BRANCH_REF.test(ref)) continue;
    const sha = await commitOf(directory, gitDir, ref);
    if (sha !== null) return sha;
  }
  return null;
};

const changedPaths = async (directory: string, from: string, to: string): Promise<ChangedPaths> => {
  if (!isSha(from) || !isSha(to)) throw new Error('changedPaths takes two 40-hex shas');
  const gitDir = await ownGitDir(directory);
  const result = await read(
    directory,
    gitDir,
    [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      `${from}..${to}`,
      '--',
    ],
    DIFF_MAX_BYTES,
  );
  if (result === null) throw new GitError(READ_FAILED, 'readFailed');
  // a cut-off list ends mid-name: keep only the names whose NUL arrived
  const { out, overflowed } = result;
  const whole = overflowed ? out.subarray(0, out.lastIndexOf(0) + 1) : out;
  const paths = whole
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '');
  const complete = !overflowed && paths.length <= DIFF_MAX_PATHS;
  return { paths: paths.slice(0, DIFF_MAX_PATHS), complete };
};

// Hashing a whole workspace's files can take a while on a big tree; past this it is killed.
const TREE_TIMEOUT_MS = 60_000;

// An exclude file past this is not a list of patterns anyone wrote by hand.
const EXCLUDE_MAX_BYTES = 1024 * 1024;

// The workspace's .git/info/exclude, copied to `into`, when it is a regular file: opened without
// following a symlink, so what is read is the file itself and nothing it points at. Answers the
// copy's path, or null when there is no such file.
const copyExclude = async (gitDir: string, into: string): Promise<string | null> => {
  const handle = await open(
    join(gitDir, 'info', 'exclude'),
    // oxlint-disable-next-line no-bitwise -- open(2) takes its flags as one bit set
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null);
  if (handle === null) return null;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    if (stats.size > EXCLUDE_MAX_BYTES) {
      console.error(`${gitDir}/info/exclude is ${stats.size} bytes, past the hub's limit`);
      throw new GitError(READ_FAILED, 'readFailed');
    }
    const { buffer, bytesRead } = await handle.read({
      buffer: Buffer.alloc(EXCLUDE_MAX_BYTES),
      position: 0,
    });
    await writeFile(into, buffer.subarray(0, bytesRead));
    return into;
  } finally {
    await handle.close();
  }
};

const workingTree = async (directory: string, copyTo?: string): Promise<string> => {
  const gitDir = await ownGitDir(directory);
  const head = await readLine(directory, gitDir, [
    'rev-parse',
    '--verify',
    '--quiet',
    'HEAD^{tree}',
  ]);
  if (head !== null && !isSha(head)) throw new GitError(READ_FAILED, 'readFailed');
  const scratch = await mkdtemp(join(tmpdir(), 'tree-'));
  try {
    // the least a directory needs to be a repository git will run against
    const scratchGit = join(scratch, 'git');
    await mkdir(join(scratchGit, 'objects'), { recursive: true });
    await mkdir(join(scratchGit, 'refs'));
    await writeFile(join(scratchGit, 'HEAD'), 'ref: refs/heads/main\n');
    const exclude = await copyExclude(gitDir, join(scratch, 'exclude'));
    const env = {
      ...baseEnv({}),
      GIT_ALLOW_PROTOCOL: '',
      GIT_NO_LAZY_FETCH: '1',
      GIT_DIR: scratchGit,
      GIT_WORK_TREE: resolve(directory),
      GIT_INDEX_FILE: join(scratch, 'index'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDir, 'objects'),
      ...configEnv([
        ...(exclude === null ? [] : [['core.excludesFile', exclude] as const]),
        ['core.fsmonitor', 'false'],
        ['core.hooksPath', '/dev/null'],
      ]),
    };
    const step = async (args: Array<string>, stdoutCap?: number): Promise<GitResult> => {
      const result = await run({
        args,
        cwd: directory,
        env,
        timeoutMs: TREE_TIMEOUT_MS,
        ...(stdoutCap === undefined ? {} : { stdoutCap }),
      });
      if (!result.ok) {
        const why = result.timedOut ? 'timed out' : result.stderr.trim();
        console.error(`git ${args[0] ?? ''} of the working tree in ${directory} failed: ${why}`);
        throw new GitError(READ_FAILED, 'readFailed');
      }
      return result;
    };
    if (head !== null) await step(['read-tree', head]);
    await step(['add', '--all', '--', '.']);
    const tree = (await step(['write-tree'], SMALL_READ_BYTES)).stdout.toString('utf8').trim();
    if (!isSha(tree)) throw new GitError(READ_FAILED, 'readFailed');
    if (copyTo !== undefined) {
      await step(['checkout-index', '--all', '--force', `--prefix=${join(resolve(copyTo), '/')}`]);
    }
    return tree;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

const CLONE_FAILED =
  'Could not clone that repository. Check the address, and that the server token can read it.';

export const createGit = (options: GitOptions = {}): Git => {
  const extraConfig = options.extraConfig ?? [];

  const init = async (directory: string): Promise<void> => {
    const result = await run({
      args: ['init', '--quiet', '--initial-branch=main'],
      cwd: directory,
      env: { ...baseEnv(options), ...configEnv(extraConfig) },
      timeoutMs: INIT_TIMEOUT_MS,
    });
    // Not a GitError: an init that fails in a directory we just made is a bug or a full disk,
    // and the client gets the fixed "something went wrong" with the detail in the log.
    if (!result.ok) throw new Error(`git init failed: ${result.stderr.trim()}`);
  };

  const clone = async (githubUrl: string, directory: string): Promise<void> => {
    const token = Bun.env['GITHUB_TOKEN'];
    if (token === undefined || token === '') {
      throw new GitError('GitHub access is not configured on this server', 'notConfigured');
    }
    const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
    const result = await run({
      args: ['clone', '--quiet', '--', githubUrl, directory],
      env: {
        ...baseEnv(options),
        ...configEnv([
          ['http.https://github.com/.extraheader', `Authorization: Basic ${auth}`],
          ...extraConfig,
        ]),
      },
      timeoutMs: CLONE_TIMEOUT_MS,
    });
    if (result.ok) return;
    const why = result.timedOut ? 'timed out' : scrub(result.stderr, token).trim();
    console.error(`git clone of ${githubUrl} failed: ${why}`);
    throw new GitError(CLONE_FAILED, 'cloneFailed');
  };

  return { init, clone, mainTip, changedPaths, workingTree };
};

// What the hub runs. Built with no options: https only, github.com only.
export const git: Git = createGit();
