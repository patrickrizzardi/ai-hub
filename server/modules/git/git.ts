/*
 * How the hub runs any git, and what every run shares: the argv spawn (Bun.spawn, never a shell, so
 * no input is ever parsed as a command line), the environment the process starts from, the hard
 * timeout, the output caps, and scrubbing a GitHub token from what is logged. repoGit.ts and
 * hubRepo.ts run every git the hub runs on top of this, on the hub-owned repositories under
 * WORKTREES_ROOT only (repoGitRun.ts has the hardening): the hub never runs git against a
 * repository an agent could have written.
 *
 * baseEnv is a clean environment (PATH and the git settings below), not the hub's, so the hub's
 * secrets are not in it, and no system or user git config is read; GIT_ALLOW_PROTOCOL is https
 * unless the caller narrows it (to nothing for a local run); GIT_TERMINAL_PROMPT=0 makes a missing
 * or rejected credential fail at once instead of waiting for someone to type.
 */

// The tree with nothing in it, which git knows without it being stored: the "since" of a branch
// that has no commit yet, so its first commit's paths all count as changed.
export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const SHA = /^[0-9a-f]{40}$/;

export const isSha = (value: string): boolean => SHA.test(value);

// A commit as answers show it: its first 12 hex digits, or 'none'.
export const shortSha = (sha: string | null | undefined): string =>
  (sha ?? '').slice(0, 12) || 'none';

// One extra git config entry, as GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n.
export type GitConfigEntry = readonly [key: string, value: string];

// What a run may narrow: the transports it may use (https by default).
export interface GitOptions {
  allowProtocol?: string;
}

// The paths two commits differ by (hubRepo.ts changedPaths), and whether the list is whole: false
// when it was cut short at its cap.
export interface ChangedPaths {
  paths: Array<string>;
  complete: boolean;
}

export interface SpawnSpec {
  args: Array<string>;
  // a program git runs under (claude/confine.ts confinedGit's bubblewrap), its own arguments first
  prefix?: Array<string>;
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
  // keep stdout (a read's answer), up to this many bytes, instead of discarding it; past the cap
  // the process is killed and the result says it overflowed
  stdoutCap?: number;
  // bytes written to git's stdin, then closed; left out, stdin is closed empty
  stdin?: Buffer;
  // a test's shorter KILL_GRACE_MS and PIPE_SETTLE_MS; left out, those
  killGraceMs?: number;
  settleMs?: number;
}

export const configEnv = (entries: ReadonlyArray<GitConfigEntry>): Record<string, string> => {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
};

// Every spawned git starts from this and nothing else (repoGit.ts builds on it too).
export const baseEnv = (options: GitOptions): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '',
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: options.allowProtocol ?? 'https',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
});

// Removes the token, and the base64 form of it that travels in the header, from text about to be
// logged.
export const scrub = (text: string, token: string): string => {
  if (token === '') return text;
  const header = Buffer.from(`x-access-token:${token}`).toString('base64');
  return text.replaceAll(token, '***').replaceAll(header, '***');
};

export interface GitResult {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  stdout: Buffer;
  // stdout passed its cap: the process was killed and stdout holds the first `cap` bytes
  overflowed: boolean;
  stderr: string;
}

// What a failure's stderr keeps for the log; the rest is read and dropped.
const STDERR_CAP = 64 * 1024;
// How long a timed-out git gets to stop after SIGTERM before SIGKILL, so it can take its lock files
// with it; and how long a pipe may stay open once git has exited (a helper it started can hold it).
const KILL_GRACE_MS = 2_000;
const PIPE_SETTLE_MS = 500;

/*
 * Reads a stream up to `cap` bytes; past it, calls `stop` (or with keepReading, reads on and drops
 * the rest). Ends early, with what it has, when `settled` fires: the process has exited and a pipe
 * still open after PIPE_SETTLE_MS is held by something git left behind.
 */
export const readCapped = async (
  stream: ReadableStream<Uint8Array>,
  cap: number,
  {
    stop,
    settled,
    onChunk,
  }: {
    stop?: () => void;
    settled: Promise<void>;
    // each piece as it is kept, in order and never past the cap: a reader that shows output while
    // it still arrives (ssh live output) takes it here
    onChunk?: (kept: Uint8Array) => void;
  },
): Promise<{ bytes: Buffer; overflowed: boolean }> => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  let overflowed = false;
  const reader = stream.getReader();
  const ended = settled.then(() => ({ done: true, value: undefined }) as const);
  for (;;) {
    const { done, value } = await Promise.race([reader.read(), ended]);
    if (done) {
      await reader.cancel().catch(() => undefined);
      return { bytes: Buffer.concat(chunks), overflowed };
    }
    if (!overflowed && size + value.byteLength > cap) {
      const kept = value.subarray(0, cap - size);
      chunks.push(kept);
      if (kept.byteLength > 0) onChunk?.(kept);
      overflowed = true;
      if (stop !== undefined) {
        stop();
        await reader.cancel().catch(() => undefined);
        return { bytes: Buffer.concat(chunks), overflowed };
      }
    } else if (!overflowed) {
      chunks.push(value);
      size += value.byteLength;
      if (value.byteLength > 0) onChunk?.(value);
    }
  }
};

/*
 * One git, argv only. Past timeoutMs it gets SIGTERM, and SIGKILL KILL_GRACE_MS later, so a git
 * that is only slow removes its own index.lock and ref locks; timedOut says the timer ended it.
 * stdout is kept up to stdoutCap (past it the process is stopped), stderr up to STDERR_CAP.
 */
export const run = async ({
  args,
  prefix = [],
  cwd,
  env,
  timeoutMs,
  stdoutCap,
  stdin,
  killGraceMs = KILL_GRACE_MS,
  settleMs = PIPE_SETTLE_MS,
}: SpawnSpec): Promise<GitResult> => {
  const child = Bun.spawn([...prefix, 'git', ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env,
    stdin: stdin ?? 'ignore',
    stdout: stdoutCap === undefined ? 'ignore' : 'pipe',
    stderr: 'pipe',
  });
  let timedOut = false;
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  timers.push(
    setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      timers.push(
        setTimeout(() => {
          child.kill('SIGKILL');
        }, killGraceMs),
      );
    }, timeoutMs),
  );
  const exited = child.exited.finally(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const settled = exited.then(async () => Bun.sleep(settleMs));
  const [out, err, exitCode] = await Promise.all([
    child.stdout instanceof ReadableStream
      ? readCapped(child.stdout, stdoutCap ?? 0, {
          stop: () => {
            child.kill('SIGTERM');
          },
          settled,
        })
      : { bytes: Buffer.alloc(0), overflowed: false },
    readCapped(child.stderr, STDERR_CAP, { settled }),
    exited,
  ]);
  return {
    ok: exitCode === 0 && !out.overflowed,
    exitCode,
    timedOut,
    stdout: out.bytes,
    overflowed: out.overflowed,
    stderr: err.bytes.toString('utf8'),
  };
};
