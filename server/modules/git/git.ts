import { dirname, resolve } from 'node:path';
import { GitError } from './errors';

/*
 * The only place the hub runs git, and what owns how it is run: the argv spawn, the environment
 * the process gets, the transport it may use, the time it may take, the GitHub credential, and
 * what is logged when it fails. Four operations: init a repository in a directory that exists,
 * clone a GitHub repository into a directory that does not, and two local reads of a workspace:
 * the commit its main branch points at (mainTip), and the paths that differ between two commits
 * (changedPaths). Each is an argv array handed to Bun.spawn, never a shell, so no input is ever
 * parsed as a command line.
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
 *  - The repository is the directory given and nothing above it (GIT_CEILING_DIRECTORIES), so a
 *    workspace that is not a repository fails instead of reading whatever repository holds it.
 *  - Settings in the workspace's own .git/config that would run a program are overridden
 *    (core.fsmonitor, core.hooksPath), no external diff or textconv runs, and no lock is taken.
 *  - A sha is checked to be 40 hex digits before it reaches git, and changedPaths' revisions are
 *    followed by `--`, so no value from a database row can be read as an option. mainTip passes
 *    git only refs it builds as refs/heads/<name>, which cannot start with a dash.
 *  - A hard timeout kills the process, and the output is parsed (a sha, a NUL-separated path
 *    list), never handed on as text. A failure logs git's message and throws a GitError with fixed
 *    text.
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
  // listed as both their old and new path
  changedPaths: (directory: string, from: string, to: string) => Promise<Array<string>>;
}

interface SpawnSpec {
  args: Array<string>;
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
  // keep stdout (a read's answer) instead of discarding it
  stdout?: boolean;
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
  stdout: string;
  stderr: string;
}

const run = async ({ args, cwd, env, timeoutMs, stdout }: SpawnSpec): Promise<GitResult> => {
  const child = Bun.spawn(['git', ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env,
    stdin: 'ignore',
    stdout: stdout === true ? 'pipe' : 'ignore',
    stderr: 'pipe',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  const [out, stderr, exitCode] = await Promise.all([
    child.stdout instanceof ReadableStream ? new Response(child.stdout).text() : '',
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    ok: exitCode === 0,
    exitCode,
    timedOut: child.signalCode !== null,
    stdout: out,
    stderr,
  };
};

const READ_FAILED = "Could not read the project's workspace";

// What every read runs with: no transport, no repository above the directory, nothing from the
// repository's own config that runs a program, no lock.
const readEnv = (directory: string): Record<string, string> => ({
  ...baseEnv({}),
  GIT_ALLOW_PROTOCOL: '',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_CEILING_DIRECTORIES: dirname(resolve(directory)),
  ...configEnv([
    ['core.fsmonitor', 'false'],
    ['core.hooksPath', '/dev/null'],
  ]),
});

// Runs a read in `directory`. Exit 1 is git's "not there" for the reads below and answers null;
// any other failure is logged and thrown as a GitError.
const read = async (directory: string, args: Array<string>): Promise<string | null> => {
  const result = await run({
    args,
    cwd: directory,
    env: readEnv(directory),
    timeoutMs: READ_TIMEOUT_MS,
    stdout: true,
  });
  if (result.ok) return result.stdout;
  if (!result.timedOut && result.exitCode === 1) return null;
  const why = result.timedOut ? 'timed out' : result.stderr.trim();
  console.error(`git ${args[0] ?? ''} in ${directory} failed: ${why}`);
  throw new GitError(READ_FAILED, 'readFailed');
};

const BRANCH_REF = /^refs\/heads\/[^\s\0]+$/;

// The sha `ref` points at as a commit, or null when there is none.
const commitOf = async (directory: string, ref: string): Promise<string | null> => {
  const out = await read(directory, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (out === null) return null;
  const sha = out.trim();
  if (!isSha(sha)) throw new GitError(READ_FAILED, 'readFailed');
  return sha;
};

const mainTip = async (directory: string): Promise<string | null> => {
  const origin = await read(directory, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const originBranch = origin?.trim().replace(/^refs\/remotes\/origin\//, 'refs/heads/');
  const head = await read(directory, ['symbolic-ref', '--quiet', 'HEAD']);
  const candidates = [originBranch, 'refs/heads/main', 'refs/heads/master', head?.trim()];
  for (const ref of candidates) {
    if (ref === undefined || !BRANCH_REF.test(ref)) continue;
    const sha = await commitOf(directory, ref);
    if (sha !== null) return sha;
  }
  return null;
};

const changedPaths = async (
  directory: string,
  from: string,
  to: string,
): Promise<Array<string>> => {
  if (!isSha(from) || !isSha(to)) throw new Error('changedPaths takes two 40-hex shas');
  const out = await read(directory, [
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    `${from}..${to}`,
    '--',
  ]);
  if (out === null) throw new GitError(READ_FAILED, 'readFailed');
  return out.split('\0').filter((path) => path !== '');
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

  return { init, clone, mainTip, changedPaths };
};

// What the hub runs. Built with no options: https only, github.com only.
export const git: Git = createGit();
