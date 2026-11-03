import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CHECK_TAIL_MAX } from '../../../shared/validation/Checks';
import { isWorkspacePath } from '../projects/workspace';
import { dropScratch, newScratch, sandboxArgs } from '../sandbox/bwrap';

// cspell:words bwrap

/*
 * Runs one acceptance check's command for the hub: `/bin/sh -c <command>` inside the sandbox every
 * agent runs in (sandbox/bwrap.ts), at the card's project workspace's path, tightened for a check:
 *  - what is bound there is not the workspace but a frozen copy of the tree the run named
 *    (git.ts workingTree), read-only, so the check sees exactly that tree: no ignored file (a
 *    hidden .env, say), and no edit the worker makes while it runs. A check can neither dirty the
 *    worker's tree nor change the tree it is checking (a test that writes into its own directory
 *    fails here, as it is a check of that tree and not a build step);
 *  - the workspace's own dependency folders (dependencyFolders), which are ignored and so not in
 *    the tree, are bound read-only over the copy, so a test run finds its installed packages;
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

// The folder a JavaScript project installs its packages into, ignored by git and so never in a tree.
const DEPENDENCY_FOLDER = 'node_modules';

export interface DependencyFolder {
  // where it is in the workspace, the directory bound
  source: string;
  // where the check sees it: the same path, over the frozen copy
  path: string;
  // relative to the workspace, for the run's history line
  name: string;
}

const isRealDirectory = async (path: string): Promise<boolean> =>
  lstat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );

const isMissing = async (path: string): Promise<boolean> =>
  lstat(path).then(
    () => false,
    () => true,
  );

/*
 * The workspace's node_modules folders a check run binds over its frozen copy (`copy`): the one at
 * the root and those one folder down (a package per folder, as a client and a server). A folder is
 * bound only when it is a real directory reached through no symlink, so a worker cannot point the
 * hub at a directory outside its project; and only when the tree has no such folder of its own,
 * whose files stand. The mount point each needs is made in the copy here.
 */
export const dependencyFolders = async (
  workspace: string,
  copy: string,
): Promise<Array<DependencyFolder>> => {
  const entries = await readdir(workspace, { withFileTypes: true }).catch(() => []);
  const names = [
    DEPENDENCY_FOLDER,
    ...entries
      .filter(
        (entry) =>
          entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== DEPENDENCY_FOLDER,
      )
      .map((entry) => join(entry.name, DEPENDENCY_FOLDER)),
  ];
  const root = await realpath(workspace);
  const found: Array<DependencyFolder> = [];
  for (const name of names) {
    const source = join(workspace, name);
    if (!(await isRealDirectory(source))) continue;
    // a symlinked folder on the way there would lead outside the project
    if ((await realpath(source).catch(() => null)) !== join(root, name)) continue;
    if (!(await isRealDirectory(join(copy, dirname(name))))) continue;
    if (!(await isMissing(join(copy, name)))) continue;
    await mkdir(join(copy, name));
    found.push({ source, path: source, name });
  }
  return found;
};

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
  dependencies,
  command,
  timeoutMs = CHECK_TIMEOUT_MS,
}: {
  // the workspace's path, where the check runs
  cwd: string;
  // the directory bound at cwd, read-only: the frozen copy of the tree the run checks
  tree: string;
  // bound read-only over it (dependencyFolders)
  dependencies: ReadonlyArray<DependencyFolder>;
  command: string;
  timeoutMs?: number;
}): Promise<CommandResult> => {
  if (!isWorkspacePath(cwd)) throw new Error('A check runs only in a project workspace');
  const scratch = newScratch('check-');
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
          inside: dependencies.map(({ source, path }) => ({ source, path })),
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
