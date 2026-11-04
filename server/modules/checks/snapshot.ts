import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isWorkspacePath } from '../projects/workspace';
import { dropScratch, newScratch, sandboxArgs } from '../sandbox/bwrap';

// cspell:words bwrap

/*
 * The frozen copy an acceptance check run checks (checks/runner.ts): the tree of a project's
 * workspace as it is on disk, named, and its files written into the run's scratch directory with
 * the workspace's ignored dependency folders copied beside them. A check binds that copy and nothing
 * of the live workspace (checks/run.ts).
 *
 * The workspace is the worker's: its agent can swap any path in it for a symlink at any moment,
 * the moment the hub has checked it included. So the hub process reads nothing in it by path. All
 * of the snapshot runs inside the sandbox every hub-run process gets (sandbox/bwrap.ts), which sees
 * the workspace read-only at its own path, the run's snapshot directory read-write, /usr and /etc
 * read-only, and nothing else: no other project, no hub file, no network, an environment of fixed
 * values only. A link anywhere in the workspace, followed by git, by cp or by the shell at any
 * moment, resolves inside that view, where there is nothing the worker's own agent cannot already
 * read. What the hub reads back is the script's stdout: the tree's sha and the dependency folders'
 * names, checked before use.
 *
 * Inside, SNAPSHOT_SCRIPT:
 *  - refuses a workspace whose .git is not a real directory of its own (a `gitdir:` file, a link, a
 *    linked worktree's commondir, borrowed alternates), with exit 3;
 *  - names the tree: HEAD's tree with every change on disk added (`add -A`, untracked files
 *    included, ignored ones not), so the same files always name the same tree. git runs against a
 *    scratch repository and index in the snapshot directory and reads the workspace's objects as an
 *    alternate, so nothing in the workspace is written and its .git/config is read only for the one
 *    HEAD lookup, with the settings that would run a program (core.fsmonitor, core.hooksPath)
 *    overridden; a clean or smudge filter it names never runs. The workspace's .gitignore files and
 *    its .git/info/exclude (copied into the scratch repository, when it is a regular file up to
 *    EXCLUDE_MAX_BYTES) decide what is left out;
 *  - writes that tree's files from the scratch index into `<snapshot>/tree` (checkout-index), links
 *    as links;
 *  - copies each ignored dependency folder (node_modules at the root and one folder down, a package
 *    per folder) that is a real directory in the workspace, whose parent is a real directory in the
 *    copy, and that the tree has no entry for, with `cp -a`, links as links.
 *
 * A snapshot past SNAPSHOT_TIMEOUT_MS is killed. Any failure answers null, with why in the log.
 */

// Copying a large dependency folder takes a while; this is a liveness bound, not a budget.
export const SNAPSHOT_TIMEOUT_MS = 5 * 60_000;

// An exclude file past this is not a list of patterns anyone wrote by hand.
const EXCLUDE_MAX_BYTES = 1024 * 1024;

// The most the script prints: a sha and a few folder names.
const STDOUT_MAX_BYTES = 64 * 1024;
const STDERR_MAX_CHARS = 4000;

// HOME inside the snapshot sandbox; a fresh directory is bound there.
const SNAPSHOT_HOME = '/home/snapshot';

const SHA = /^[0-9a-f]{40}$/;
// node_modules, or <folder>/node_modules with a folder name of no control character
// oxlint-disable-next-line no-control-regex -- the control characters are what it refuses
const DEPENDENCY_NAME = /^(?:[^/\u0000-\u001f\u007f]+\/)?node_modules$/;

// Runs with `set -eu` in /bin/sh; its inputs are the environment's SNAPSHOT_* values, set by the
// hub. Prints the tree's sha and then each copied folder's name, each followed by a NUL.
const SNAPSHOT_SCRIPT = `set -eu
ws=$SNAPSHOT_WORKSPACE
out=$SNAPSHOT_OUT
refuse() { printf '%s\\n' "$1" >&2; exit 3; }
cd "$ws"
if [ -h .git ] || [ ! -d .git ]; then refuse 'no .git directory'; fi
for pointer in commondir objects/info/alternates objects/info/http-alternates; do
  if [ -e ".git/$pointer" ] || [ -h ".git/$pointer" ]; then
    refuse ".git/$pointer points at another repository"
  fi
done
repo=$out/git
mkdir -p "$repo/objects" "$repo/refs" "$repo/info" "$out/tree"
printf 'ref: refs/heads/main\\n' > "$repo/HEAD"
if [ -f .git/info/exclude ]; then
  head -c $((SNAPSHOT_EXCLUDE_MAX + 1)) .git/info/exclude > "$repo/info/exclude"
  if [ "$(wc -c < "$repo/info/exclude")" -gt "$SNAPSHOT_EXCLUDE_MAX" ]; then
    refuse '.git/info/exclude is past the hub limit'
  fi
fi
set +e
head=$(GIT_DIR="$ws/.git" git rev-parse --verify --quiet 'HEAD^{tree}')
found=$?
set -e
case $found in
  0) ;;
  1) head= ;;
  *) exit 4 ;;
esac
export GIT_DIR="$repo" GIT_WORK_TREE="$ws" GIT_INDEX_FILE="$out/index"
export GIT_ALTERNATE_OBJECT_DIRECTORIES="$ws/.git/objects"
if [ -n "$head" ]; then git read-tree "$head"; fi
git add --all -- .
tree=$(git write-tree)
git checkout-index --all --force --prefix="$out/tree/"
printf '%s\\0' "$tree"
for name in node_modules */node_modules; do
  if [ "$name" = node_modules/node_modules ]; then continue; fi
  if [ -h "$name" ] || [ ! -d "$name" ]; then continue; fi
  parent=$(dirname "$name")
  if [ -h "$out/tree/$parent" ] || [ ! -d "$out/tree/$parent" ]; then continue; fi
  if [ -e "$out/tree/$name" ] || [ -h "$out/tree/$name" ]; then continue; fi
  cp -a -- "$name" "$out/tree/$name"
  printf '%s\\0' "$name"
done
`;

export interface Snapshot {
  // the tree's sha
  tree: string;
  // the directory holding the tree's files and the copied dependency folders
  copy: string;
  // the dependency folders copied in, relative to the workspace
  dependencies: Array<string>;
}

// Reads a stream up to `cap` bytes; past it, calls `stop` and answers null.
const readCapped = async (
  stream: ReadableStream<Uint8Array>,
  cap: number,
  stop: () => void,
): Promise<Buffer | null> => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > cap) {
      stop();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

// The last `max` characters of a stream's text.
const tailOf = async (stream: ReadableStream<Uint8Array>, max: number): Promise<string> => {
  const decoder = new TextDecoder();
  let tail = '';
  for await (const chunk of stream) {
    tail = (tail + decoder.decode(chunk, { stream: true })).slice(-max);
  }
  return (tail + decoder.decode()).slice(-max);
};

/*
 * Snapshots the workspace `workspace` into `<into>/snapshot` (see the header). `into` is the run's
 * scratch directory, which the hub made and the worker cannot reach; the sandbox's own HOME and
 * /tmp are made under it too.
 */
export const takeSnapshot = async (workspace: string, into: string): Promise<Snapshot | null> => {
  if (!isWorkspacePath(workspace)) {
    throw new Error('A snapshot is taken only of a project workspace');
  }
  const out = join(into, 'snapshot');
  mkdirSync(out);
  const scratch = newScratch('snapshot-', into);
  try {
    const child = Bun.spawn(
      [
        'bwrap',
        ...sandboxArgs({
          cwd: workspace,
          readOnly: true,
          network: 'none',
          home: SNAPSHOT_HOME,
          scratch,
          binds: [{ path: out, readOnly: false }],
          command: '/bin/sh',
        }),
        '-c',
        SNAPSHOT_SCRIPT,
      ],
      {
        env: {
          PATH: Bun.env['PATH'] ?? '/usr/bin:/bin',
          HOME: SNAPSHOT_HOME,
          LC_ALL: 'C',
          SNAPSHOT_WORKSPACE: workspace,
          SNAPSHOT_OUT: out,
          SNAPSHOT_EXCLUDE_MAX: String(EXCLUDE_MAX_BYTES),
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
          GIT_NO_LAZY_FETCH: '1',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_CONFIG_COUNT: '2',
          GIT_CONFIG_KEY_0: 'core.fsmonitor',
          GIT_CONFIG_VALUE_0: 'false',
          GIT_CONFIG_KEY_1: 'core.hooksPath',
          GIT_CONFIG_VALUE_1: '/dev/null',
        },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: SNAPSHOT_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      readCapped(child.stdout, STDOUT_MAX_BYTES, () => {
        child.kill('SIGKILL');
      }),
      tailOf(child.stderr, STDERR_MAX_CHARS),
      child.exited,
    ]);
    if (exitCode !== 0 || stdout === null) {
      const why =
        child.signalCode === null ? stderr.trim() : `ended by ${String(child.signalCode)}`;
      console.error(`The snapshot of ${workspace} failed (exit ${exitCode}): ${why}`);
      return null;
    }
    const [tree = '', ...names] = stdout.toString('utf8').split('\0').slice(0, -1);
    if (!SHA.test(tree)) {
      console.error(`The snapshot of ${workspace} named no tree`);
      return null;
    }
    return {
      tree,
      copy: join(out, 'tree'),
      dependencies: names.filter((name) => DEPENDENCY_NAME.test(name)),
    };
  } finally {
    dropScratch(scratch);
  }
};
