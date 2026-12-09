import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import ProjectToolchain from '../../database/models/ProjectToolchain';
import { removeTree } from '../sandbox/removeTree';
import { mayLaunchSet } from './definition';
import type { ToolchainDefinition } from './definition';
import type { Hold } from './state';
import {
  projectCachePath,
  projectCachesPath,
  projectDotCachePath,
  projectGeneralCachePath,
  projectLaunchesPath,
  toolchainsRoot,
} from './paths';
import { installEnded, publishToolchain } from './settings';
import { toolchains } from './toolchains';
import type { Toolchains } from './toolchains';
import { compareVersions } from './versionOrder';

/*
 * What one launch of an agent gets of its project's toolchains (docs/toolchains.md, "Launch"):
 * resolved by the hub before the sandbox starts (prepareLaunchToolchains, from execute.ts), and laid
 * out as binds, PATH and variables when the sandbox is built (launchLayout, from claude/confine.ts).
 *
 * Preparing a launch, in order:
 *  1. The project's picks, read from the hub's own record (projectToolchains); the project id is the
 *     session row's, never anything the agent supplies. A project with none holds and installs
 *     nothing, and is only told which installed toolchains it could ask the owner to attach.
 *  2. A hold on every picked version, before anything else (state.ts): a removal of the version's
 *     files is refused from then on, and one that passed its check just before queues ahead of the
 *     install below, which then puts the version back. Once the installs are answered, the holds of
 *     every version the launch did not mount are released at once: a hold is a claim on what a
 *     session has mounted, so a failed or still installing version (whose install carries on, and
 *     refuses a removal while it runs) is not one, and the owner's "Remove files" is not refused
 *     for a session that has none of it.
 *  3. Each version's install: answered at once when it is in place; started when it is not (the
 *     toolchain's row goes to every client, as a Settings install does); joined when one is under
 *     way. A version whose last install failed is not retried by a launch, since a failure that
 *     repeats (a checksum that does not match) would download it again on every turn; the owner
 *     retries it in Settings. The launch waits for the installs at most INSTALL_WAIT_MS, all
 *     together; one still going then carries on in the background and is there from a later
 *     launch.
 *  4. A writable launch (a worktree or a scratch folder) gets its project's cache folder for each
 *     toolchain, made here and owned by the hub's user; a read-only launch (a project's shared
 *     folder, a consultant) gets none of it.
 * A version that failed, is still installing, or has left the catalog is missing: the launch starts
 * without it, never fails for it, and the agent is told which and why (prompt.ts). The holds of the
 * versions it mounted are the launch's until release(), which the turn calls however it ends
 * (execute.ts), and are released here when preparing itself throws or is stopped.
 *
 * Package caches are persistent state an agent of the project can write, so one session's agent
 * can poison what the next one installs: the same trust boundary as the project's own folder. A
 * cache never reaches another project (each is bound at its own path, and only into its own
 * project's launches) or a read-only launch, whose cache is a folder in its own HOME that goes with
 * the launch.
 */

// Long enough for Go, Node.js or Python (63 to 77 MB) at about 2 MB/s, or Rust's five archives
// (216 MB) at about 4 MB/s, unpacking included; short enough that a project's first turn after a
// pick does not sit for minutes behind a slow vendor.
export const INSTALL_WAIT_MS = 60_000;

// Under the launch's HOME: the versioned names, and a read-only launch's caches.
const HOME_FOLDER = '.toolchains';

export interface MountedToolchain {
  definition: ToolchainDefinition;
  // the installs to bind, newest version first; each path is <root>/<name>/<version>
  versions: Array<{ version: string; install: string }>;
  // the project's cache folder on the volume (a writable launch), or null for one in the launch's
  // own HOME (a read-only launch)
  projectCache: string | null;
}

export interface MissingToolchain {
  label: string;
  version: string;
  // why, in plain words for the agent, completing "<label> <version> "
  reason: string;
}

// An installed toolchain the launch's project does not pick, for the prompt to offer.
export interface UnattachedToolchain {
  label: string;
  // the installed versions, newest first
  versions: Array<string>;
}

export interface LaunchToolchains {
  // in catalog order
  mounted: Array<MountedToolchain>;
  missing: Array<MissingToolchain>;
  // every toolchain with an installed version that the project picks no version of, in catalog
  // order; empty for a session with no project
  unattached: Array<UnattachedToolchain>;
  // ends every hold the launch took, once; never throws
  release: () => void;
}

export const NO_TOOLCHAINS: LaunchToolchains = {
  mounted: [],
  missing: [],
  unattached: [],
  release: () => undefined,
};

type Outcome = { installed: string } | { failed: string } | 'waiting';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'it stopped on an unexpected error';

/*
 * One picked version's install, as the launch needs it: the install's path, or why there is none.
 * Never rejects. Called after the version's hold is taken. The launch stops waiting for it at its
 * cap, so what follows the install's end (the row pushed to every client, the version marked
 * verified) runs here whenever that is.
 */
const installFor = async (
  definition: ToolchainDefinition,
  version: string,
  ctx: Toolchains,
): Promise<Outcome> => {
  const before = ctx.states.stateOf(definition, version);
  if (before.state === 'failed') {
    return { failed: before.failure?.message ?? 'its last install failed' };
  }
  const starts = before.state === 'notInstalled';
  const ended = ctx.states.install(definition, version).then(
    (done) => ({ done }),
    (error: unknown) => ({ error }),
  );
  // the row now says installing
  if (starts) await publishToolchain(definition.name, ctx);
  const end = await ended;
  if ('error' in end) {
    const { error } = end;
    if (starts) await installEnded(definition, version, { installed: false, error }, ctx);
    return { failed: ctx.states.stateOf(definition, version).failure?.message ?? messageOf(error) };
  }
  // a removal that was under way when the hold was taken finished first, and this put it back
  if (starts || end.done.pin.installedAt !== before.installedAt) {
    await installEnded(definition, version, { installed: true }, ctx);
  }
  return { installed: end.done.path };
};

interface Wait {
  passed: Promise<'waiting'>;
  clear: () => void;
}

// Settles after `ms`, or at once when the signal aborts.
const waitFor = (ms: number, signal: AbortSignal): Wait => {
  const ends = Promise.withResolvers<'waiting'>();
  const stop = (): void => {
    ends.resolve('waiting');
  };
  const timer = setTimeout(stop, ms);
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return {
    passed: ends.promise,
    clear: () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    },
  };
};

// How long a failure's text may run in the agent's prompt
const REASON_MAX = 300;

/*
 * Why a version is missing, for the prompt. A failure's text can quote what a vendor's archive or
 * metadata held (a member's name, an address), so it is kept to one line of at most REASON_MAX
 * characters: nothing in it can start a line of its own in the hub's block.
 */
const reasonOf = (outcome: Exclude<Outcome, { installed: string }>, waitMs: number): string => {
  if (outcome === 'waiting') {
    return `is still installing after the ${Math.round(waitMs / 1000)} seconds a launch waits; it carries on, and is there from a later turn once it finishes`;
  }
  const text = outcome.failed.replace(/\s+/g, ' ').trim();
  const kept = text.length > REASON_MAX ? `${text.slice(0, REASON_MAX)}…` : text;
  return `could not be installed: ${kept}`;
};

/*
 * The catalog's toolchains that hold an installed version and that none of `pickedNames` names, read
 * from the same registry and install states the launch installs from. O(toolchains x versions on
 * disk) time and memory: one folder listing and one state read per version.
 */
const unattachedOf = (
  ctx: Toolchains,
  pickedNames: ReadonlySet<string>,
): Array<UnattachedToolchain> => {
  const unattached: Array<UnattachedToolchain> = [];
  for (const definition of ctx.registry.list()) {
    if (pickedNames.has(definition.name)) continue;
    const versions = ctx.states
      .onDisk(definition)
      .filter((version) => ctx.states.stateOf(definition, version).state === 'installed')
      .sort((a, b) => compareVersions(b, a));
    if (versions.length > 0) unattached.push({ label: definition.label, versions });
  }
  return unattached;
};

/*
 * The toolchains for one launch of session `sessionId` in `projectId` (null for a session with no
 * project, which gets none), as the header says. `writable` is false for a launch whose folder is
 * mounted read-only. A Stop (`signal`) ends the wait at once: the holds are released and the abort's
 * reason is thrown.
 */
export const prepareLaunchToolchains = async (
  {
    projectId,
    sessionId,
    writable,
    signal,
    waitMs = INSTALL_WAIT_MS,
  }: {
    projectId: number | null;
    sessionId: string;
    writable: boolean;
    signal: AbortSignal;
    waitMs?: number;
  },
  given?: Toolchains,
): Promise<LaunchToolchains> => {
  if (projectId === null) return NO_TOOLCHAINS;
  const picks = await ProjectToolchain.findAll({
    where: { projectId },
    attributes: ['toolchain', 'version'],
  });
  const ctx = given ?? toolchains();
  if (picks.length === 0) {
    return {
      mounted: [],
      missing: [],
      unattached: unattachedOf(ctx, new Set()),
      release: () => undefined,
    };
  }
  // one per known pick, in order
  let holds: Array<Hold> = [];
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    for (const hold of holds) hold.release();
  };
  try {
    const missing: Array<MissingToolchain> = [];
    const known: Array<{ definition: ToolchainDefinition; version: string }> = [];
    for (const { toolchain, version } of picks) {
      const definition = ctx.registry.find(toolchain);
      if (definition === null) {
        missing.push({ label: toolchain, version, reason: "is no longer in the hub's catalog" });
      } else known.push({ definition, version });
    }
    // every hold before any install is asked for
    for (const { definition, version } of known) {
      holds.push(ctx.states.hold(definition.name, version, sessionId));
    }
    const wait = waitFor(waitMs, signal);
    const outcomes = await Promise.all(
      known.map(async ({ definition, version }) =>
        Promise.race([installFor(definition, version, ctx), wait.passed]),
      ),
    );
    wait.clear();
    if (signal.aborted) throw signal.reason;
    // from here the mounted set is known: what is not in it is not claimed
    const mountedAt = outcomes.map(
      (outcome) => typeof outcome === 'object' && 'installed' in outcome,
    );
    holds.forEach((hold, at) => {
      if (!mountedAt[at]) hold.release();
    });
    holds = holds.filter((_, at) => mountedAt[at]);
    const root = toolchainsRoot();
    const mounted: Array<MountedToolchain> = [];
    for (const definition of ctx.registry.list()) {
      const versions: MountedToolchain['versions'] = [];
      known.forEach((pick, at) => {
        if (pick.definition !== definition) return;
        const outcome = outcomes[at] ?? 'waiting';
        if (typeof outcome === 'object' && 'installed' in outcome) {
          versions.push({ version: pick.version, install: outcome.installed });
        } else {
          missing.push({
            label: definition.label,
            version: pick.version,
            reason: reasonOf(outcome, waitMs),
          });
        }
      });
      if (versions.length === 0) continue;
      versions.sort((a, b) => compareVersions(b.version, a.version));
      let projectCache: string | null = null;
      if (writable) {
        projectCache = projectCachePath(root, projectId, definition.name);
        // isolation is by bind, not by secrecy: 0700 keeps the hub's user the only reader outside
        mkdirSync(projectCache, { recursive: true, mode: 0o700 });
      }
      mounted.push({ definition, versions, projectCache });
    }
    const pickedNames = new Set(picks.map(({ toolchain }) => toolchain));
    return { mounted, missing, unattached: unattachedOf(ctx, pickedNames), release };
  } catch (error) {
    release();
    throw error;
  }
};

/*
 * A launch's toolchains as the sandbox is built with them, for a launch whose HOME is `home`:
 *  - binds: each install read-only at its own path, and each project cache read-write at its own
 *    path; nothing else of the volume (no other version, toolchain or project, and no staging);
 *  - path: what goes ahead of the hub's PATH, in this order: every install's bin folders (catalog
 *    order, newest version first, so a plain `node` is the newest Node.js picked and comes before
 *    the image's Bun-backed /usr/local/bun-node-fallback-bin/node), then the versioned names, then
 *    the bin folders of what the agent installed into its caches, so the hub's verified programs
 *    are found before anything an agent wrote into a cache that persists;
 *  - env: each toolchain's variables (its definition's environment, given its newest install and
 *    its cache), a variable the confinement owns dropped (definition.ts mayLaunchSet);
 *  - dirs and links: what the hub makes in the launch's HOME before the start: a read-only launch's
 *    cache folders, and the versioned-names folder holding `<program>-<version>` links to each
 *    picked version's main programs, made only for a toolchain with more than one version mounted,
 *    and only to a program the install holds;
 *  - caches: each toolchain's cache folder as the agent sees it, and whether it is kept.
 * It writes nothing (makeLaunchHome does), so the prompt (prompt.ts) reads the same layout the
 * sandbox is built from.
 */
export interface LaunchLayout {
  binds: Array<{ path: string; readOnly: boolean }>;
  path: Array<string>;
  env: Record<string, string>;
  dirs: Array<string>;
  links: Array<{ path: string; target: string }>;
  caches: Map<string, { path: string; kept: boolean }>;
  // per toolchain, the versioned names made for it, in the order of its versions
  versioned: Map<string, Array<string>>;
}

export const launchLayout = (launch: LaunchToolchains, home: string): LaunchLayout => {
  const own = join(home, HOME_FOLDER);
  const namesDir = join(own, 'bin');
  const layout: LaunchLayout = {
    binds: [],
    path: [],
    env: {},
    dirs: [],
    links: [],
    caches: new Map(),
    versioned: new Map(),
  };
  const cacheBins: Array<string> = [];
  for (const { definition, versions, projectCache } of launch.mounted) {
    const cache = projectCache ?? join(own, 'cache', definition.name);
    layout.caches.set(definition.name, { path: cache, kept: projectCache !== null });
    if (projectCache === null) layout.dirs.push(cache);
    else layout.binds.push({ path: projectCache, readOnly: false });
    for (const { install } of versions) {
      layout.binds.push({ path: install, readOnly: true });
      layout.path.push(...definition.binDirs.map((dir) => join(install, dir)));
    }
    if (versions.length > 1) {
      const names: Array<string> = [];
      for (const { version, install } of versions) {
        for (const program of definition.versionedPrograms) {
          const name = `${program.name}-${version}`;
          const target = join(install, program.path);
          if (!existsSync(target)) continue;
          names.push(name);
          layout.links.push({ path: join(namesDir, name), target });
        }
      }
      layout.versioned.set(definition.name, names);
    }
    const newest = versions[0]?.install ?? '';
    const environment = definition.environment({ install: newest, cache });
    for (const [name, value] of Object.entries(environment.env)) {
      if (mayLaunchSet(name)) layout.env[name] = value;
      else console.error(`Toolchain ${definition.name} sets ${name}, which a launch never takes`);
    }
    cacheBins.push(...environment.path.filter((dir) => isAbsolute(dir)));
  }
  if (layout.links.length > 0) {
    layout.dirs.push(namesDir);
    layout.path.push(namesDir);
  }
  layout.path.push(...new Set(cacheBins));
  return layout;
};

/*
 * Makes a layout's folders and links in the launch's scratch HOME (`scratchHome`, the folder bound
 * at `home` in the sandbox), before the sandbox starts. Refuses a folder or link outside HOME, which
 * launchLayout never makes.
 */
export const makeLaunchHome = (layout: LaunchLayout, home: string, scratchHome: string): void => {
  const inside = (path: string): string => {
    const rest = relative(home, path);
    if (rest === '' || rest.startsWith('..') || isAbsolute(rest)) {
      throw new Error(`${path} is not inside the launch's HOME`);
    }
    return join(scratchHome, rest);
  };
  for (const dir of layout.dirs) mkdirSync(inside(dir), { recursive: true, mode: 0o700 });
  for (const { path, target } of layout.links) symlinkSync(target, inside(path));
};

/*
 * Deletes every toolchain cache of a project, for its delete (projects/projects.ts): nothing else
 * would ever read them again, and the settings page's disk total does not count them. Read-only
 * folders an agent left there (a Go module cache) included; a project with none is no error.
 */
export const removeProjectCaches = async (projectId: number): Promise<void> => {
  const root = toolchainsRoot();
  await removeTree(projectCachesPath(root, projectId));
  await removeTree(projectGeneralCachePath(root, projectId));
  await removeTree(projectLaunchesPath(root, projectId));
  await removeTree(projectDotCachePath(root, projectId));
};
