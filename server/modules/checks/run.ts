import { CHECK_TAIL_MAX } from '../../../shared/validation/Checks';
import { isWorkspacePath } from '../projects/workspace';
import { dropScratch, newScratch, sandboxArgs } from '../sandbox/bwrap';

// cspell:words bwrap

/*
 * Runs one acceptance check's command for the hub: `/bin/sh -c <command>` inside the sandbox every
 * agent runs in (sandbox/bwrap.ts), at the card's project workspace's path, tightened for a check:
 *  - what is bound there is not the workspace but the run's snapshot (checks/snapshot.ts): a frozen
 *    copy of the tree the run named, with the workspace's ignored dependency folders copied in so a
 *    test run finds its installed packages, read-only. Nothing of the live workspace is bound, so
 *    the check sees exactly that copy: no other ignored file (a hidden .env, say), no git history
 *    (a check that runs git fails), and no edit or link swap the worker makes while it runs. A
 *    check can neither dirty the worker's tree nor change the copy it is checking (a test that
 *    writes into its own directory fails here, as it is a check of that tree and not a build step);
 *  - no network: a network namespace of its own, so a check is a proof of the tree alone, and the
 *    compose services, the database included, are out of reach;
 *  - an environment of PATH, HOME and LANG only, built here and never copied from the hub's, which
 *    holds its secrets;
 *  - a fresh HOME and /tmp per check, removed when it exits;
 *  - a liveness timeout (CHECK_TIMEOUT_MS) after which the process and everything it started are
 *    killed with SIGKILL (bwrap's --die-with-parent and its PID namespace take the rest down);
 *  - stdout and stderr read as they arrive into one tail of the last CHECK_TAIL_MAX characters, so
 *    a check that prints without end never blocks on a full pipe and never fills the hub's memory.
 *    NUL characters are dropped from it, since the database stores no NUL in text.
 * stdin is closed. The command is the check's text as the plan or a lead wrote it: it runs with the
 * powers an agent's own Bash call has in its project, less the network and the write, and never with
 * the hub's.
 *
 * A path that is not a workspace (projects/workspace.ts isWorkspacePath) throws before anything
 * starts. A command that cannot start (bwrap missing, say) answers a failed result, as a command
 * that exits non-zero does.
 */

// A check is a test run, not a build farm job: ten minutes is a liveness bound, not a budget.
export const CHECK_TIMEOUT_MS = 10 * 60_000;

// HOME inside the sandbox; a fresh directory per check is bound there.
const CHECK_HOME = '/home/check';

export interface CommandResult {
  // null when a signal ended it
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  tail: string;
}

// Reads a stream as text, handing each piece to `take`, until it ends.
const drain = async (
  stream: ReadableStream<Uint8Array>,
  take: (text: string) => void,
): Promise<void> => {
  const decoder = new TextDecoder();
  for await (const chunk of stream) take(decoder.decode(chunk, { stream: true }));
  take(decoder.decode());
};

export const runCommand = async ({
  cwd,
  tree,
  scratchIn,
  command,
  timeoutMs = CHECK_TIMEOUT_MS,
}: {
  // the workspace's path, where the check runs
  cwd: string;
  // the directory bound at cwd, read-only: the snapshot's copy the run checks
  tree: string;
  // the directory the check's own HOME and /tmp are made in: the run's scratch directory
  scratchIn: string;
  command: string;
  timeoutMs?: number;
}): Promise<CommandResult> => {
  if (!isWorkspacePath(cwd)) throw new Error('A check runs only in a project workspace');
  const scratch = newScratch('check-', scratchIn);
  const started = performance.now();
  let tail = '';
  const take = (text: string): void => {
    tail = (tail + text.replaceAll('\0', '')).slice(-CHECK_TAIL_MAX);
  };
  try {
    const child = Bun.spawn(
      [
        'bwrap',
        ...sandboxArgs({
          cwd,
          source: tree,
          readOnly: true,
          network: 'none',
          home: CHECK_HOME,
          scratch,
          binds: [],
          command: '/bin/sh',
        }),
        '-c',
        command,
      ],
      {
        cwd,
        env: { PATH: Bun.env['PATH'] ?? '/usr/bin:/bin', HOME: CHECK_HOME, LANG: 'C.UTF-8' },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
      },
    );
    const [exitCode] = await Promise.all([
      child.exited,
      drain(child.stdout, take),
      drain(child.stderr, take),
    ]);
    const signal = child.signalCode === null ? null : String(child.signalCode);
    return {
      exitCode: signal === null ? exitCode : null,
      signal,
      timedOut: signal !== null && child.killed,
      durationMs: Math.round(performance.now() - started),
      tail,
    };
  } catch (error) {
    console.error(`An acceptance check could not start in ${cwd}`, error);
    return {
      exitCode: null,
      signal: null,
      timedOut: false,
      durationMs: Math.round(performance.now() - started),
      tail: `${tail}\nThe hub could not start the check.`.slice(-CHECK_TAIL_MAX),
    };
  } finally {
    dropScratch(scratch);
  }
};
