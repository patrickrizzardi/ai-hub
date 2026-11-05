import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// cspell:words bwrap userns

/*
 * The bubblewrap recipe every process the hub runs on a project's behalf is confined by: an agent's
 * whole CLI (claude/confine.ts), the snapshot of a workspace an acceptance check run takes
 * (checks/snapshot.ts) and a check's command (checks/run.ts). One recipe, so no hub-run process
 * reaches anything an agent's own Bash call cannot.
 *
 * Inside, the process sees:
 *  - its project directory, at the same path as outside: read-write, or read-only when asked, so
 *    a write into it then fails in the kernel. What is bound there is the project directory itself,
 *    or another directory the caller names in its place (an acceptance check's frozen copy of the
 *    project's tree, checks/snapshot.ts);
 *  - /usr (with the /bin, /lib, /lib64, /sbin links) and /etc read-only: the toolchain (bun, git,
 *    the shells) and TLS certificates;
 *  - the extra paths its caller binds at their own path (the agent's CLI binary, read-only, and the
 *    SDK's resume directory; a check run's snapshot directory, read-write, while the snapshot is
 *    taken);
 *  - its own HOME and /tmp: two directories of a per-launch scratch directory (newScratch);
 *  - a fresh /proc for a new PID namespace, so no process outside the launch is visible, the hub
 *    and its environment included;
 *  - nothing else (no other project and no other scratch directory), and the sandbox's own root is
 *    read-only, so a write outside the project, HOME, /tmp and the caller's writable binds fails.
 * The network is never the hub's: every process gets a network namespace of its own with only a
 * loopback, so no compose service (the databases included), no listener of the hub or the host and
 * no outside host is reachable directly. A snapshot or a check gets nothing more (`network:
 * 'none'`). An agent gets one way out (`network` an EgressNetwork, `mode: 'egress'`): the directory of unix sockets its
 * launch's egress proxy listens on (sandbox/egress.ts), bound read-only, and the relay
 * (sandbox/relay.ts) as the first process, which listens on the sandbox's 127.0.0.1 ports, forwards
 * each to its socket, and starts the command with the proxy variables set. There is no mode that
 * shares the hub's network. The OS user stays the same (bun), in a user namespace of its own with
 * every capability dropped and no further namespace creatable inside it.
 *
 * bwrap passes its own environment to the process, so whoever spawns it decides the environment:
 * never the hub's, which holds its secrets.
 *
 * Needs the container settings in compose.yml (security_opt): without them bwrap cannot create
 * its namespaces.
 */

// A sandbox loopback port the relay listens on, and the socket it forwards each connection to.
export interface RelayListener {
  port: number;
  socket: string;
}

// An agent's way out (sandbox/egress.ts openEgress builds it).
export interface EgressNetwork {
  mode: 'egress';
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
  // what is bound at cwd: cwd itself when left out
  source?: string;
  // true mounts the project directory read-only
  readOnly: boolean;
  // 'none': a network namespace of its own with loopback only; egress: that, plus the sockets out
  network: 'none' | EgressNetwork;
  // HOME as the process sees it
  home: string;
  // this launch's scratch directory (newScratch), holding the home and tmp directories bound in
  scratch: string;
  // further paths bound in at their own path, after HOME and before the project
  binds: ReadonlyArray<{ path: string; readOnly: boolean }>;
  // the program to start; its arguments follow the returned list
  command: string;
}

/*
 * What starts first under egress: Bun running the relay, which then starts `command` in `cwd`. The
 * relay itself starts in the socket directory and with --no-env-file and --config=/dev/null, since
 * Bun otherwise reads a .env file and a bunfig.toml from its working directory: a project's own
 * .env would reach the agent's environment (an ANTHROPIC_BASE_URL in it would send the account's
 * token elsewhere) and its bunfig's preload would run before the relay.
 */
const relayStart = (network: EgressNetwork, cwd: string, command: string): Array<string> => [
  '--chdir',
  network.dir,
  '--',
  process.execPath,
  '--no-env-file',
  '--config=/dev/null',
  network.relay,
  cwd,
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

export const sandboxArgs = ({
  cwd,
  source = cwd,
  readOnly,
  network,
  home,
  scratch,
  binds,
  command,
}: SandboxSpec): Array<string> => [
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
  '--bind',
  join(scratch, 'tmp'),
  '/tmp',
  '--bind',
  join(scratch, 'home'),
  home,
  ...binds.flatMap(({ path, readOnly: bindReadOnly }) => [
    bindReadOnly ? '--ro-bind' : '--bind',
    path,
    path,
  ]),
  ...(network === 'none' ? [] : egressBinds(network)),
  readOnly ? '--ro-bind' : '--bind',
  source,
  cwd,
  // the sandbox's own root (where the mount points above live) read-only, so a write anywhere
  // else fails instead of landing in a throwaway directory the process then believes was written
  '--remount-ro',
  '/',
  ...(network === 'none' ? ['--chdir', cwd, '--', command] : relayStart(network, cwd, command)),
];

// A fresh scratch directory under `parent` (the hub's temp dir unless given), with the home and tmp
// directories a sandbox binds in. The caller removes it (dropScratch) when the process has exited.
export const newScratch = (prefix: string, parent: string = tmpdir()): string => {
  const scratch = mkdtempSync(join(parent, prefix));
  mkdirSync(join(scratch, 'home'));
  mkdirSync(join(scratch, 'tmp'));
  return scratch;
};

// Removes a scratch directory; never throws, since it runs where a process has just exited.
export const dropScratch = (scratch: string): void => {
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch (error) {
    console.error(`Removing sandbox scratch ${scratch} failed`, error);
  }
};
