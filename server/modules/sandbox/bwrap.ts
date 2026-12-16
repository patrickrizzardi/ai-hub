import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from './removeTree';

// cspell:words bwrap userns

/*
 * The bubblewrap recipe an agent's whole CLI is confined by (claude/confine.ts confinedSpawn), and
 * an editor's VS Code server too, unchanged (editor/launch.ts). Its namespaces and system folders
 * (systemArgs) also start one more sandbox, confine.ts confinedGit's, which binds its own paths
 * after them and gets no way out at all.
 *
 * Inside, the process sees:
 *  - its project directory, at the same path as outside (a worktree at /work/repo instead,
 *    worktreeMount.ts): read-write, or read-only when asked, so a write into it then fails in the
 *    kernel;
 *  - /usr (with the /bin, /lib, /lib64, /sbin links) and /etc read-only: the image's own programs
 *    (bun, a Bun-backed node, git, curl, gcc, the shells) and TLS certificates;
 *  - the extra paths its caller binds at their own path (the agent's CLI binary, read-only, the
 *    SDK's resume directory, the repository a worktree or a shared folder is checked out of, each
 *    toolchain install its project picks, read-only, and that project's toolchain caches in a
 *    writable launch, read-write: toolchains/launch.ts launchLayout);
 *  - its own HOME and /tmp: two directories of a per-launch scratch directory (newScratch), which
 *    is removed with everything in it once the process has exited (dropScratch);
 *  - a fresh /proc for a new PID namespace, so no process outside the launch is visible, the hub
 *    and its environment included;
 *  - nothing else (no other project and no other scratch directory), and the sandbox's own root is
 *    read-only, so a write outside the project, HOME, /tmp and the caller's writable binds fails.
 * The network is never the hub's: the process gets a network namespace of its own with only a
 * loopback, so no compose service (the databases included), no listener of the hub or the host and
 * no outside host is reachable directly. Its one way out (`network`, an EgressNetwork) is the
 * directory of unix sockets its launch's egress proxy listens on (sandbox/egress.ts), bound
 * read-only, and the relay (sandbox/relay.ts) as the first process, which listens on the sandbox's
 * 127.0.0.1 ports, forwards each to its socket, and starts the command with the proxy variables
 * set. There is no mode that shares the hub's network. The OS user stays the same (bun), in a user namespace of its own with
 * every capability dropped and no further namespace creatable inside it.
 *
 * bwrap passes its own environment to the process, so whoever spawns it decides the environment:
 * never the hub's, which holds its secrets.
 *
 * Needs the container settings in compose.yml (security_opt): without them bwrap cannot create
 * its namespaces.
 */

/*
 * bwrap itself, by its absolute path, found once on the hub's own PATH. bwrap is started outside
 * the sandbox with the agent's environment, whose PATH puts agent-writable folders first (a
 * project's toolchain caches, toolchains/launch.ts), so a spawn of plain `bwrap` would run whatever
 * an agent left there under that name, unconfined. Every sandbox starts through this path.
 */
let bwrapPath: string | null = null;

export const bwrapBinary = (): string => {
  bwrapPath ??= Bun.which('bwrap', { PATH: process.env['PATH'] ?? '' });
  if (bwrapPath === null) throw new Error("bwrap is not on the hub's PATH");
  return bwrapPath;
};

export const AGENT_NICENESS = 10;

let niceProgram: string | null = null;

export const lowPriorityBwrap = (): { file: string; leading: Array<string> } => {
  niceProgram ??= Bun.which('nice', { PATH: '/usr/bin:/bin' });
  if (niceProgram === null) throw new Error('nice is not in /usr/bin or /bin');
  return { file: niceProgram, leading: ['-n', String(AGENT_NICENESS), bwrapBinary()] };
};

// A sandbox loopback port the relay listens on, and the socket it forwards each connection to.
export interface RelayListener {
  port: number;
  socket: string;
}

// An agent's way out (sandbox/egress.ts openEgress builds it).
export interface EgressNetwork {
  // the launch's socket directory, bound read-only at its own path
  dir: string;
  // the relay script, bound read-only at its own path
  relay: string;
  // the HTTP proxy, which the relay names in HTTPS_PROXY and the rest
  proxy: RelayListener;
  // one per service allowed for this launch
  services: ReadonlyArray<RelayListener>;
}

export interface SandboxSpec {
  // the project directory, the only writable path besides HOME and /tmp unless readOnly
  cwd: string;
  // true mounts the project directory read-only
  readOnly: boolean;
  cwdAt?: string;
  // a network namespace of its own with loopback only, plus the sockets out
  network: EgressNetwork;
  // HOME as the process sees it
  home: string;
  // this launch's scratch directory (newScratch), holding the home and tmp directories bound in
  scratch: string;
  // further paths bound in, after HOME and before the project: at their own path, or at `at` when
  // given (which must already exist inside the sandbox, as a folder in a read-only bind does)
  binds: ReadonlyArray<{ path: string; readOnly: boolean; at?: string }>;
  insideProject?: ReadonlyArray<{ path: string; readOnly: boolean; at: string }>;
  // the program to start; its arguments follow the returned list
  command: string;
  reachSocket?: string;
}

export const REACH_SOCKET_NAME = '.hub-reach.sock';
export const REACH_SOCKET_INSIDE = `/tmp/${REACH_SOCKET_NAME}`;

/*
 * What starts first: Bun running the relay, which then starts `command` in `cwd`. The
 * relay itself starts in the socket directory and with --no-env-file and --config=/dev/null, since
 * Bun otherwise reads a .env file and a bunfig.toml from its working directory: a project's own
 * .env would reach the agent's environment (an ANTHROPIC_BASE_URL in it would send the account's
 * token elsewhere) and its bunfig's preload would run before the relay.
 */
const relayStart = (
  network: EgressNetwork,
  cwd: string,
  command: string,
  reachSocket: string | undefined,
): Array<string> => [
  '--chdir',
  network.dir,
  '--',
  process.execPath,
  '--no-env-file',
  '--config=/dev/null',
  network.relay,
  cwd,
  ...(reachSocket === undefined ? [] : [`--reach=${reachSocket}`]),
  ...[network.proxy, ...network.services].map(({ port, socket }) => `${port}=${socket}`),
  '--',
  command,
];

// The paths egress binds read-only: the sockets, the relay, and Bun when /usr does not hold it.
const egressBinds = (network: EgressNetwork): Array<string> =>
  [
    network.dir,
    network.relay,
    ...(process.execPath.startsWith('/usr/') ? [] : [process.execPath]),
  ].flatMap((path) => ['--ro-bind', path, path]);

// The namespaces and system folders every sandbox starts with: none of them shares the hub's
// network, so what follows decides the only way out, if any.
export const systemArgs = (): Array<string> => [
  '--unshare-all',
  // a user namespace of its own, and none creatable inside it, so mounts cannot be redone
  '--unshare-user',
  '--disable-userns',
  '--die-with-parent',
  '--new-session',
  '--cap-drop',
  'ALL',
  '--ro-bind',
  '/usr',
  '/usr',
  '--symlink',
  'usr/bin',
  '/bin',
  '--symlink',
  'usr/sbin',
  '/sbin',
  '--symlink',
  'usr/lib',
  '/lib',
  '--symlink',
  'usr/lib64',
  '/lib64',
  '--ro-bind',
  '/etc',
  '/etc',
  '--proc',
  '/proc',
  '--dev',
  '/dev',
];

export const sandboxArgs = ({
  cwd,
  readOnly,
  cwdAt = cwd,
  network,
  home,
  scratch,
  binds,
  insideProject = [],
  command,
  reachSocket,
}: SandboxSpec): Array<string> => [
  ...systemArgs(),
  '--bind',
  join(scratch, 'tmp'),
  '/tmp',
  '--bind',
  join(scratch, 'home'),
  home,
  ...binds.flatMap(({ path, readOnly: bindReadOnly, at }) => [
    bindReadOnly ? '--ro-bind' : '--bind',
    path,
    at ?? path,
  ]),
  ...egressBinds(network),
  ...[...new Set([cwdAt, cwd])].flatMap((at) => [readOnly ? '--ro-bind' : '--bind', cwd, at]),
  ...insideProject.flatMap(({ path, readOnly: bindReadOnly, at }) => [
    bindReadOnly ? '--ro-bind' : '--bind',
    path,
    at,
  ]),
  // the sandbox's own root (where the mount points above live) read-only, so a write anywhere
  // else fails instead of landing in a throwaway directory the process then believes was written
  '--remount-ro',
  '/',
  ...relayStart(network, cwdAt, command, reachSocket),
];

// A fresh scratch directory under `parent` (the hub's temp dir unless given; an editor's go in a
// folder of their own, swept at the hub's start), with the home and tmp directories a sandbox binds
// in. The caller removes it (dropScratch) when the process has exited.
export const newScratch = (prefix: string, parent: string = tmpdir()): string => {
  const scratch = mkdtempSync(join(parent, prefix));
  mkdirSync(join(scratch, 'home'));
  mkdirSync(join(scratch, 'tmp'));
  return scratch;
};

/*
 * Starts removing a scratch directory once its process has exited, read-only folders the agent left
 * in it included (removeTree.ts): a Go module cache, or anything an agent made read-only, would
 * otherwise stop the removal and leave the folder in the hub's temp dir. It runs where a process has
 * just exited, so it returns at once and never throws; a failure is logged.
 */
export const dropScratch = (scratch: string): void => {
  removeTree(scratch).catch((error: unknown) => {
    console.error(`Removing agent scratch ${scratch} failed`, error);
  });
};
