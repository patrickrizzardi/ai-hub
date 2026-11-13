import { readCapped } from '../git/git';
import { classifySshEnd } from './sshErrors';
import { failed, succeeded } from './transport';
import type { Result, RunOutput } from './transport';

/*
 * One ssh client process, argv only (never a shell), from a clean environment: the hub's own holds
 * its secrets and ssh needs none of them. Ends it when the time is up (SIGTERM, SIGKILL
 * KILL_GRACE_MS later), when the caller aborts, or when either output passes maxBytes, and says
 * which. Output is capped while it is read, so a command that prints without end costs maxBytes of
 * memory, not the host's.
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
  // paths kept out of an error's detail
  privatePaths?: ReadonlyArray<string>;
}

const sshEnvironment = (): Record<string, string> => ({
  PATH: Bun.env['PATH'] ?? '',
  LC_ALL: 'C',
});

type SshChild = Bun.Subprocess<'ignore', 'pipe', 'pipe'>;

const startSsh = (argv: ReadonlyArray<string>): Result<SshChild> => {
  try {
    return succeeded(
      Bun.spawn(['ssh', ...argv], {
        env: sshEnvironment(),
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    );
  } catch (error) {
    return failed({ kind: 'unreachable', detail: `ssh could not be started: ${String(error)}` });
  }
};

export const runSsh = async ({
  argv,
  timeoutMs,
  maxBytes,
  signal,
  privatePaths = [],
}: SshRunSpec): Promise<Result<RunOutput>> => {
  if (signal.aborted) return failed({ kind: 'cancelled' });
  const started = startSsh(argv);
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
    readCapped(child.stdout, maxBytes, { stop, settled }),
    readCapped(child.stderr, maxBytes, { stop, settled }),
    exited,
  ]);
  if (endedBy.reason === 'cancelled') return failed({ kind: 'cancelled' });
  if (endedBy.reason === 'timeout') return failed({ kind: 'timeout' });
  const truncated = out.overflowed || err.overflowed;
  const stderr = err.bytes.toString('utf8');
  if (!truncated) {
    const transportFailure = classifySshEnd(exitCode, stderr, privatePaths);
    if (transportFailure !== null) return failed(transportFailure);
  }
  return succeeded({
    exitCode: truncated ? TRUNCATED_EXIT_CODE : exitCode,
    stdout: out.bytes.toString('utf8'),
    stderr,
    truncated,
  });
};
