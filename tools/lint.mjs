import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SUPPRESSIONS_PATH = 'oxlint-suppressions.json';
const repositoryBin = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.bin');

const run = (program, programArguments) =>
  spawnSync(join(repositoryBin, program), programArguments, { stdio: 'inherit' }).status ?? 1;

const oxlintStatus = run('oxlint', [
  '.',
  '--config',
  '.oxlintrc.json',
  '--fix',
  ...process.argv.slice(2),
]);

// oxlint --fix rewrites oxlint-suppressions.json without its trailing newline even when nothing
// changed. That file is the only one --fix leaves unformatted, so Prettier formats it back here.
const prettierStatus = existsSync(SUPPRESSIONS_PATH)
  ? run('prettier', ['--write', '--log-level', 'warn', SUPPRESSIONS_PATH])
  : 0;

process.exit(oxlintStatus !== 0 ? oxlintStatus : prettierStatus);
