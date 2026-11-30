import { readCapped } from '../git/git';
import { sshBinary } from './sshBinaries';
import type { SshProgram } from './sshBinaries';
import { failed, succeeded } from './transport';
import type { OutputListener, Result, RunOutput } from './transport';

/*
 * One ssh client process, argv only (never a shell), from a clean environment: the hub's own holds
 * its secrets and ssh needs none of them; `env` adds what this connection needs (its agent socket,
 * its pinned host key). Ends it when the time is up (SIGTERM, SIGKILL KILL_GRACE_MS later), when
 * the caller aborts, or when either output passes maxBytes, and says which. Output is capped while
 * it is read, so a command that prints without end costs maxBytes of memory, not the server's.
 * What the exit code means is the caller's to read: this only reports how the process ended.
 */

const KILL_GRACE_MS = 2_000;
// how long a pipe may stay open once ssh has exited (a forked ControlMaster can hold it)
const PIPE_SETTLE_MS = 100;
const TRUNCATED_EXIT_CODE = -1;

export interface SshRunSpec {
  argv: ReadonlyArray<string>;
  timeoutMs: number;
  maxBytes: number;
  signal: AbortSignal;
  env?: Readonly<Record<string, string>>;
  // the OpenSSH program to start; ssh unless a caller needs another (ssh-keyscan reads a host key)
  program?: SshProgram;
  // text of the command's output as it arrives, in order, within maxBytes of each stream
  onOutput?: OutputListener;
}

const sshEnvironment = (extra: Readonly<Record<string, string>>): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '',
  LC_ALL: 'C',
  ...extra,
});

export type SshChild = Bun.Subprocess<'ignore', 'pipe', 'pipe'>;

export const startSsh = (
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string>>,
  program: SshProgram = 'ssh',
): Result<SshChild> => {
  try {
    return succeeded(
      Bun.spawn([sshBinary(program), ...argv], {
        env: sshEnvironment(env),
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    );
  } catch (error) {
    return failed({
      kind: 'notConfigured',
      detail: `${program} could not be started: ${String(error)}`,
    });
  }
};

/*
 * The `onChunk` of one stream for readCapped: its bytes as text for the listener. A character split
 * across two reads is held until the rest of it arrives (a streaming decoder), never passed on as
 * two replacement characters. A character still open when the stream ends is dropped: the finished
 * row's text, which replaces the live one, holds it.
 */
export const listening = (
  stream: 'stdout' | 'stderr',
  onOutput: OutputListener | undefined,
): { onChunk?: (kept: Uint8Array) => void } => {
  if (onOutput === undefined) return {};
  const decoder = new TextDecoder('utf-8');
  return {
    onChunk: (kept) => {
      const text = decoder.decode(kept, { stream: true });
      if (text !== '') onOutput(stream, text);
    },
  };
};

export const runSsh = async ({
  argv,
  timeoutMs,
  maxBytes,
  signal,
  env = {},
  program = 'ssh',
  onOutput,
}: SshRunSpec): Promise<Result<RunOutput>> => {
  if (signal.aborted) return failed({ kind: 'cancelled' });
  const started = startSsh(argv, env, program);
  if (!started.ok) return started;
  const child = started.value;
  // what ended the process, when the hub did
  const endedBy: { reason: 'timeout' | 'cancelled' | null } = { reason: null };
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const stop = (): void => {
    child.kill('SIGTERM');
    timers.push(
      setTimeout(() => {
        child.kill('SIGKILL');
      }, KILL_GRACE_MS),
    );
  };
  timers.push(
    setTimeout(() => {
      endedBy.reason = 'timeout';
      stop();
    }, timeoutMs),
  );
  const onAbort = (): void => {
    endedBy.reason = 'cancelled';
    stop();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  const exited = child.exited.finally(() => {
    for (const timer of timers) clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  });
  const settled = exited.then(async () => Bun.sleep(PIPE_SETTLE_MS));
  const [out, err, exitCode] = await Promise.all([
    readCapped(child.stdout, maxBytes, { stop, settled, ...listening('stdout', onOutput) }),
    readCapped(child.stderr, maxBytes, { stop, settled, ...listening('stderr', onOutput) }),
    exited,
  ]);
  if (endedBy.reason === 'cancelled') return failed({ kind: 'cancelled' });
  if (endedBy.reason === 'timeout') return failed({ kind: 'timeout' });
  const truncated = out.overflowed || err.overflowed;
  return succeeded({
    exitCode: truncated ? TRUNCATED_EXIT_CODE : exitCode,
    stdout: out.bytes.toString('utf8'),
    stderr: err.bytes.toString('utf8'),
    truncated,
  });
};
