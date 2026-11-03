import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// cspell:words bwrap userns

/*
 * The bubblewrap recipe every process the hub runs on a project's behalf is confined by: an agent's
 * whole CLI (claude/confine.ts) and an acceptance check's command (checks/run.ts). One recipe, so
 * a check can reach nothing an agent's own Bash call cannot.
 *
 * Inside, the process sees:
 *  - its project directory, at the same path as outside, and nothing else under the workspaces
 *    root: read-write, or read-only when asked, so a write into it then fails in the kernel. What is
 *    bound there is the project directory itself, or another directory the caller names in its
 *    place (an acceptance check's frozen copy of the project's tree), with read-only directories
 *    the caller names bound over paths inside it (the project's own dependency folders);
 *  - /usr (with the /bin, /lib, /lib64, /sbin links) and /etc read-only: the toolchain (bun, git,
 *    the shells) and TLS certificates;
 *  - the extra paths its caller binds at their own path (the agent's CLI binary, read-only, and the
 *    SDK's resume directory);
 *  - its own HOME and /tmp: two directories of a per-launch scratch directory (newScratch);
 *  - a fresh /proc for a new PID namespace, so no process outside the launch is visible, the hub
 *    and its environment included;
 *  - nothing else, and the sandbox's own root is read-only, so a write outside the project, HOME
 *    and /tmp fails.
 * The network is shared with the hub for an agent, and absent for a check (`network: 'none'`: only
 * a loopback of its own, so no compose service, database included, and no outside host is
 * reachable). The OS user stays the same (bun), in a user namespace of its own with every capability
 * dropped and no further namespace creatable inside it.
 *
 * bwrap passes its own environment to the process, so whoever spawns it decides the environment:
 * never the hub's, which holds its secrets.
 *
 * Needs the container settings in compose.yml (security_opt): without them bwrap cannot create
 * its namespaces.
 */

export interface SandboxSpec {
  // the project directory, the only writable path besides HOME and /tmp unless readOnly
  cwd: string;
  // what is bound at cwd: cwd itself when left out
  source?: string;
  // read-only directories bound over paths inside cwd, after it; each path must already exist in
  // what is bound at cwd, as the mount point
  inside?: ReadonlyArray<{ source: string; path: string }>;
  // true mounts the project directory read-only
  readOnly: boolean;
  // 'shared': the hub's network; 'none': a network namespace of its own with loopback only
  network: 'shared' | 'none';
  // HOME as the process sees it
  home: string;
  // this launch's scratch directory (newScratch), holding the home and tmp directories bound in
  scratch: string;
  // further paths bound in at their own path, after HOME and before the project
  binds: ReadonlyArray<{ path: string; readOnly: boolean }>;
  // the program to start; its arguments follow the returned list
  command: string;
}

export const sandboxArgs = ({
  cwd,
  source = cwd,
  inside = [],
  readOnly,
  network,
  home,
  scratch,
  binds,
  command,
}: SandboxSpec): Array<string> => [
  '--unshare-all',
  ...(network === 'shared' ? ['--share-net'] : []),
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
  readOnly ? '--ro-bind' : '--bind',
  source,
  cwd,
  ...inside.flatMap(({ source: from, path }) => ['--ro-bind', from, path]),
  // the sandbox's own root (where the mount points above live) read-only, so a write anywhere
  // else fails instead of landing in a throwaway directory the process then believes was written
  '--remount-ro',
  '/',
  '--chdir',
  cwd,
  '--',
  command,
];

// A fresh scratch directory under the hub's temp dir, with the home and tmp directories a sandbox
// binds in. The caller removes it (dropScratch) when the process has exited.
export const newScratch = (prefix: string): string => {
  const scratch = mkdtempSync(join(tmpdir(), prefix));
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
