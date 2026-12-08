import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellQuote } from '../hostAccess/shellQuote';

/*
 * Puts the idle watch (run/) into an agent's sandbox: the folder of its program, bound read-only at
 * its own path, and two small scripts, hub-run and hub-wait, in a folder of the launch's HOME that
 * goes first on the agent's PATH. The program needs only Bun (the relay's own requirement), run the
 * way the relay is: without a .env or bunfig from the working directory, which a project could use
 * to put code ahead of it.
 */

// The program, bound into the sandbox read-only at this path.
export const IDLE_PROGRAM_DIR = join(import.meta.dir, 'run');

const PROGRAM_ENTRY = join(IDLE_PROGRAM_DIR, 'main.ts');

// The folder of HOME the two scripts are in.
export const IDLE_BIN_FOLDER = '.hub-bin';

const script = (bun: string, mode: 'run' | 'wait'): string =>
  `#!/bin/sh\nexec ${shellQuote(bun)} --no-env-file --config=/dev/null ${shellQuote(PROGRAM_ENTRY)} ${mode} "$@"\n`;

/*
 * Writes hub-run and hub-wait into HOME/.hub-bin of the launch (`scratchHome` is the HOME directory
 * as the hub sees it) and returns the folder as the sandbox sees it, given its HOME there.
 * `bun` is the program that runs them: the hub's own, which the sandbox has (bwrap.ts).
 */
export const installIdleScripts = (
  scratchHome: string,
  home: string,
  bun: string = process.execPath,
): string => {
  const folder = join(scratchHome, IDLE_BIN_FOLDER);
  mkdirSync(folder, { mode: 0o755 });
  for (const [name, mode] of [
    ['hub-run', 'run'],
    ['hub-wait', 'wait'],
  ] as const) {
    const path = join(folder, name);
    writeFileSync(path, script(bun, mode));
    chmodSync(path, 0o755);
  }
  return join(home, IDLE_BIN_FOLDER);
};
