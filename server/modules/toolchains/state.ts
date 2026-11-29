import { toolchainFailureCodes } from '../../../shared/validation/Toolchains';
import type {
  ToolchainFailure,
  ToolchainFailureCode,
  ToolchainInstallState,
} from '../../../shared/validation/Toolchains';
import type { ToolchainDefinition } from './definition';
import { ToolchainsError } from './errors';
import type { Installed, Installer } from './install';

/*
 * What the hub knows of each version's install, and which running sessions hold one
 * (docs/toolchains.md, "Install state" and "Holds"). Process memory over the cache volume:
 *  - installed is read from the volume on every look (install.ts, the version's pin), so it is
 *    true whoever installed it and survives a restart;
 *  - installing is an install this process has under way;
 *  - failed is the last install's failure, kept in memory until the install is retried, the version
 *    leaves the owner's list (forget) or the hub restarts (nothing is left on the volume by a
 *    failed install, so there is nothing to read back), or a folder at the version's path the hub did not install, read from the volume;
 *  - anything else is notInstalled.
 * An install in this process outranks what the volume says, and what the volume holds outranks a
 * remembered failure (another process may have installed the version since).
 *
 * A hold is a running session's claim on a version it mounts, taken by the launch before it asks
 * for the install and released when the session's launch ends. Removing a version's files is
 * refused while a session holds it. The launch takes its hold, then calls install(): an install
 * queues behind a removal of the same version (install.ts runs one install or removal of a version
 * at a time), so a removal that passed its check just before the hold was taken finishes first and
 * the launch's install puts the version back. Holds live in memory, like a running session.
 */

export interface VersionInstall {
  state: ToolchainInstallState;
  // installed only
  diskBytes: number | null;
  installedAt: string | null;
  // failed only
  failure: ToolchainFailure | null;
}

export interface Hold {
  // ends the hold, once; never throws
  release: () => void;
}

export type FilesRemoval =
  | { refused: 'installing' }
  | { refused: 'held'; holders: Array<string> }
  | { removed: Promise<boolean> };

export interface InstallStates {
  stateOf: (definition: ToolchainDefinition, version: string) => VersionInstall;
  // the versions the cache holds a folder for, installed or not
  onDisk: (definition: ToolchainDefinition) => Array<string>;
  /*
   * The version's install: started, or the one under way joined; one already in the cache is
   * answered as it is. A remembered failure is forgotten as the retry starts. Rejects with the
   * install's error, whose failure stateOf answers from then on.
   */
  install: (definition: ToolchainDefinition, version: string) => Promise<Installed>;
  /*
   * Drops the remembered failure of a version, called when the version leaves the allowed list, so
   * adding it again starts from notInstalled rather than an old outage's error. An install under
   * way, an install in the cache and a folder the hub did not install are untouched: they are read
   * from the process and the volume, not remembered.
   */
  forget: (definition: ToolchainDefinition, version: string) => void;
  /*
   * A number that grows with every change of this process's install states of the toolchain: an
   * install starting, ending or failing, a failure forgotten, files removed. Whoever holds two
   * rows of one toolchain keeps the one with the larger number, whatever order they arrived in.
   * Counted up from the process's start time in milliseconds, so a restarted hub's rows outrank
   * every row of an earlier run, and never repeated within a run. A toolchain with no change yet
   * answers the start value.
   */
  revisionOf: (name: string) => number;
  hold: (name: string, version: string, holder: string) => Hold;
  // who holds the version now, as each hold named itself, one entry per holder
  holders: (name: string, version: string) => Array<string>;
  /*
   * Deletes the version's install, refused while it installs or a session holds it. The checks
   * and the start of the removal happen with nothing awaited between them, so no install of this
   * process starts in between.
   */
  removeFiles: (definition: ToolchainDefinition, version: string) => FilesRemoval;
}

const FAILURE_CODES: ReadonlySet<string> = new Set(toolchainFailureCodes);

const isFailureCode = (code: string): code is ToolchainFailureCode => FAILURE_CODES.has(code);

/*
 * An install's error as the failure the settings page shows: a refusal of the installer keeps its
 * code and message, a vendor that answered 404 for the release says the version does not exist,
 * and anything else is logged and named installFailed, since its text was not written to be shown.
 */
export const failureOf = (
  definition: ToolchainDefinition,
  version: string,
  error: unknown,
  at: string | null,
): ToolchainFailure => {
  if (error instanceof ToolchainsError) {
    if (error.code === 'vendorFailed' && error.kind === 'notFound') {
      return {
        code: 'versionNotFound',
        message: `${definition.vendor} has no ${definition.label} ${version}: ${error.message}`,
        at,
      };
    }
    if (isFailureCode(error.code)) return { code: error.code, message: error.message, at };
  }
  console.error(`Installing ${definition.label} ${version} failed`, error);
  return {
    code: 'installFailed',
    message: `Installing ${definition.label} ${version} stopped on an unexpected error; the hub's log has the details`,
    at,
  };
};

const keyOf = (name: string, version: string): string => `${name} ${version}`;

export const createInstallStates = ({
  installer,
  now = () => new Date(),
}: {
  installer: Installer;
  now?: () => Date;
}): InstallStates => {
  const installing = new Map<string, Promise<Installed>>();
  const failed = new Map<string, ToolchainFailure>();
  const holds = new Map<string, Map<number, string>>();
  let lastHold = 0;
  const startRevision = now().getTime();
  let lastRevision = startRevision;
  const revisions = new Map<string, number>();

  // Stamps a change of the toolchain's install states; the clock is only the starting point, the
  // counter is what keeps two changes in one millisecond apart.
  const stamp = (name: string): void => {
    lastRevision += 1;
    revisions.set(name, lastRevision);
  };

  const stateOf: InstallStates['stateOf'] = (definition, version) => {
    const key = keyOf(definition.name, version);
    const none = { diskBytes: null, installedAt: null, failure: null };
    if (installing.has(key)) return { ...none, state: 'installing' };
    try {
      const found = installer.installed(definition, version);
      if (found !== null) {
        return {
          ...none,
          state: 'installed',
          diskBytes: found.pin.diskBytes,
          installedAt: found.pin.installedAt,
        };
      }
    } catch (error) {
      return { ...none, state: 'failed', failure: failureOf(definition, version, error, null) };
    }
    const failure = failed.get(key);
    return failure === undefined
      ? { ...none, state: 'notInstalled' }
      : { ...none, state: 'failed', failure };
  };

  const install: InstallStates['install'] = async (definition, version) => {
    const key = keyOf(definition.name, version);
    const running = installing.get(key);
    if (running !== undefined) return running;
    failed.delete(key);
    const started = installer.install(definition, version).then(
      (done) => {
        installing.delete(key);
        stamp(definition.name);
        return done;
      },
      (error: unknown) => {
        installing.delete(key);
        failed.set(key, failureOf(definition, version, error, now().toISOString()));
        stamp(definition.name);
        throw error;
      },
    );
    installing.set(key, started);
    stamp(definition.name);
    return started;
  };

  const holders: InstallStates['holders'] = (name, version) => [
    ...new Set(holds.get(keyOf(name, version))?.values() ?? []),
  ];

  return {
    stateOf,
    onDisk: (definition) => installer.versions(definition),
    install,
    forget: (definition, version) => {
      if (failed.delete(keyOf(definition.name, version))) stamp(definition.name);
    },
    revisionOf: (name) => revisions.get(name) ?? startRevision,
    hold: (name, version, holder) => {
      const key = keyOf(name, version);
      lastHold += 1;
      const id = lastHold;
      const held = holds.get(key) ?? new Map<number, string>();
      held.set(id, holder);
      holds.set(key, held);
      return {
        release: () => {
          const left = holds.get(key);
          left?.delete(id);
          if (left?.size === 0) holds.delete(key);
        },
      };
    },
    holders,
    removeFiles: (definition, version) => {
      if (installing.has(keyOf(definition.name, version))) return { refused: 'installing' };
      const held = holders(definition.name, version);
      if (held.length > 0) return { refused: 'held', holders: held };
      const removed = installer.remove(definition, version).finally(() => {
        stamp(definition.name);
      });
      return { removed };
    },
  };
};
