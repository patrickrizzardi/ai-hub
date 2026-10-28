import { GitError } from './errors';

/*
 * The only place the hub runs git, and what owns how it is run: the argv spawn, the environment
 * the process gets, the transport it may use, the time it may take, the GitHub credential, and
 * what is logged when it fails. Two operations: init a repository in a directory that exists, and
 * clone a GitHub repository into a directory that does not. Both are an argv array handed to
 * Bun.spawn, never a shell, so no input is ever parsed as a command line.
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
}

interface SpawnSpec {
  args: Array<string>;
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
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
  timedOut: boolean;
  stderr: string;
}

const run = async ({ args, cwd, env, timeoutMs }: SpawnSpec): Promise<GitResult> => {
  const child = Bun.spawn(['git', ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return { ok: exitCode === 0, timedOut: child.signalCode !== null, stderr };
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

  return { init, clone };
};

// What the hub runs. Built with no options: https only, github.com only.
export const git: Git = createGit();
