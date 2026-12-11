import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellQuote } from '../hostAccess/shellQuote';
import { HEAVY_GATED_COMMANDS } from './settings';

export const HEAVY_GATE_DIR = join(import.meta.dir, 'run');

const GATE_SCRIPT = join(HEAVY_GATE_DIR, 'gate.sh');

export const HEAVY_RUN_COMMAND = 'hub-heavy';

const gatedPatterns = (prefixes: ReadonlyArray<string>): string =>
  prefixes.map((prefix) => `${shellQuote(prefix)}*`).join('|');

export const shimScript = (
  tool: string,
  prefixes: ReadonlyArray<string>,
  folder: string,
  leaseDir: string,
): string =>
  [
    '#!/bin/sh',
    `real=$(PATH=$(printf %s "$PATH" | tr ':' '\\n' | grep -vxF ${shellQuote(folder)} | paste -sd: -); command -v ${shellQuote(tool)}) || { echo ${shellQuote(`hub: ${tool} is not on PATH`)} >&2; exit 127; }`,
    `key="$1 \${2-}"`,
    `case "$key" in ${gatedPatterns(prefixes)}) exec sh ${shellQuote(GATE_SCRIPT)} ${shellQuote(leaseDir)} "$real" "$@";; esac`,
    'exec "$real" "$@"',
    '',
  ].join('\n');

export const heavyRunScript = (leaseDir: string): string =>
  `#!/bin/sh\nif [ "\${1-}" = "--" ]; then shift; fi\nexec sh ${shellQuote(GATE_SCRIPT)} ${shellQuote(leaseDir)} "$@"\n`;

const writeExecutable = (path: string, text: string): void => {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
};

export const installHeavyShims = (
  hubFolder: string,
  sandboxFolder: string,
  leaseDir: string,
  searchPath: string,
): Array<string> => {
  writeExecutable(join(hubFolder, HEAVY_RUN_COMMAND), heavyRunScript(leaseDir));
  const shimmed: Array<string> = [HEAVY_RUN_COMMAND];
  for (const [tool, prefixes] of Object.entries(HEAVY_GATED_COMMANDS)) {
    if (Bun.which(tool, { PATH: searchPath }) === null) continue;
    writeExecutable(join(hubFolder, tool), shimScript(tool, prefixes, sandboxFolder, leaseDir));
    shimmed.push(tool);
  }
  return shimmed;
};
