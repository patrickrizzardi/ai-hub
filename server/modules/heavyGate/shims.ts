// cspell:words ungated
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellQuote } from '../hostAccess/shellQuote';
import { HEAVY_GATED_COMMANDS, HEAVY_UNGATED_FIRST_ARGUMENTS } from './settings';

export const HEAVY_GATE_DIR = join(import.meta.dir, 'run');

const GATE_SCRIPT = join(HEAVY_GATE_DIR, 'gate.sh');

export const HEAVY_RUN_COMMAND = 'hub-heavy';

const shellPattern = (pattern: string): string =>
  pattern.endsWith('*') ? `${shellQuote(pattern.slice(0, -1))}*` : shellQuote(pattern);

const gatedPatterns = (patterns: ReadonlyArray<string>): string =>
  patterns.map(shellPattern).join('|');

const ungatedLine = (firstArguments: ReadonlyArray<string>): Array<string> =>
  firstArguments.length === 0
    ? []
    : [`case "\${1-}" in ${firstArguments.map(shellQuote).join('|')}) exec "$real" "$@";; esac`];

export interface ShimPlace {
  folder: string;
  leaseDir: string;
  ungatedFirstArguments?: ReadonlyArray<string>;
}

export const shimScript = (
  tool: string,
  patterns: ReadonlyArray<string>,
  { folder, leaseDir, ungatedFirstArguments = [] }: ShimPlace,
): string =>
  [
    '#!/bin/sh',
    `real=$(PATH=$(printf %s "$PATH" | /usr/bin/tr ':' '\\n' | /usr/bin/grep -vxF ${shellQuote(folder)} | /usr/bin/grep '^/' | /usr/bin/paste -sd: -); command -v ${shellQuote(tool)})`,
    `case "$real" in /*) ;; *) echo ${shellQuote(`hub: ${tool} is not on PATH`)} >&2; exit 127;; esac`,
    ...ungatedLine(ungatedFirstArguments),
    `key="$1 \${2-}"`,
    `case "$key" in ${gatedPatterns(patterns)}) exec /bin/sh ${shellQuote(GATE_SCRIPT)} ${shellQuote(leaseDir)} "$real" "$@";; esac`,
    'exec "$real" "$@"',
    '',
  ].join('\n');

export const heavyRunScript = (leaseDir: string): string =>
  `#!/bin/sh\nif [ "\${1-}" = "--" ]; then shift; fi\nexec /bin/sh ${shellQuote(GATE_SCRIPT)} ${shellQuote(leaseDir)} "$@"\n`;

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
  for (const [tool, patterns] of Object.entries(HEAVY_GATED_COMMANDS)) {
    if (Bun.which(tool, { PATH: searchPath }) === null) continue;
    writeExecutable(
      join(hubFolder, tool),
      shimScript(tool, patterns, {
        folder: sandboxFolder,
        leaseDir,
        ungatedFirstArguments: HEAVY_UNGATED_FIRST_ARGUMENTS[tool] ?? [],
      }),
    );
    shimmed.push(tool);
  }
  return shimmed;
};
