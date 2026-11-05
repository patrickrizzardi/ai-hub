import { installer } from './install';
import type { Installer } from './install';
import { registry } from './registry';
import type { Registry } from './registry';
import { createInstallStates } from './state';
import type { InstallStates } from './state';
import { versionChecker } from './versions';
import type { VersionChecker } from './versions';

/*
 * What the toolchains settings, routes and (later) the sandbox's launch work with: the catalog, the
 * version lookup, the installer over the cache volume, and the install states and holds over that
 * installer. Made on first use, so a process that never touches toolchains never reads
 * TOOLCHAINS_ROOT; the hub's one of each is shared, so every caller sees the same installs under
 * way, the same failures and the same holds.
 */

export interface Toolchains {
  registry: Registry;
  checker: VersionChecker;
  installer: Installer;
  states: InstallStates;
}

let made: Toolchains | null = null;
let parts: Omit<Toolchains, 'states'> | null = null;

export const toolchains = (): Toolchains => {
  if (made === null) {
    const using = parts ?? { registry, checker: versionChecker(), installer: installer() };
    made = { ...using, states: createInstallStates({ installer: using.installer }) };
  }
  return made;
};

/*
 * For a test that drives the routes against fake vendors: the catalog (definitions made pointed at
 * the fakes), the checker and the installer (over a scratch cache) everything above is made with.
 * Called before the module is first used; a later call is refused, since what was made keeps what
 * it was made with.
 */
export const useToolchainsForTests = (next: Omit<Toolchains, 'states'>): void => {
  if (made !== null) throw new Error('The toolchains module is already in use');
  parts = next;
};
