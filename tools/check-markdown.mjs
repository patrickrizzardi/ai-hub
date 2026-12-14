import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const ALLOWED_FOLDERS = ['docs/', 'research/', 'marketing/', '.github/', '.claude/rules/'];
const ALLOWED_FILE_NAMES = ['README.md', 'CHANGELOG.md'];
const BASELINE_PATH = 'markdown-baseline.txt';
const GIT_LIST_ARGUMENTS = [
  'ls-files',
  '--cached',
  '--others',
  '--exclude-standard',
  '-z',
  '--',
  '*.md',
];

const isAllowed = (file) =>
  ALLOWED_FOLDERS.some((folder) => file.startsWith(folder)) ||
  ALLOWED_FILE_NAMES.includes(file.split('/').at(-1));

const isInsideNodeModules = (file) => file.split('/').includes('node_modules');

const listMarkdownFiles = () => {
  const output = execFileSync('git', GIT_LIST_ARGUMENTS, { encoding: 'utf8' });
  const files = output.split('\0').filter((file) => file !== '');
  return files.filter((file) => existsSync(file) && !isInsideNodeModules(file));
};

const splitLines = (text) => text.split(/\r?\n/).filter((line) => line !== '');

const readBaseline = () =>
  existsSync(BASELINE_PATH) ? splitLines(readFileSync(BASELINE_PATH, 'utf8')) : [];

const strayFiles = listMarkdownFiles().filter((file) => !isAllowed(file));
const baseline = readBaseline();
const newStrays = strayFiles.filter((file) => !baseline.includes(file));
const staleBaselineEntries = baseline.filter((file) => !strayFiles.includes(file));

for (const file of newStrays) {
  console.error(
    `${file} is outside the markdown allowlist (Hub Notes Protocol). Put this in your report, on the card or in a hub note, unless the ask named this file. A doc that justifies skipping a fix is not a fix, and neither is adding it to ${BASELINE_PATH}.`,
  );
}
for (const file of staleBaselineEntries) {
  console.error(
    `${file} is in ${BASELINE_PATH} but is no longer a stray markdown file (deleted, moved into the allowlist or ignored). Remove the entry from ${BASELINE_PATH}.`,
  );
}
process.exit(newStrays.length + staleBaselineEntries.length === 0 ? 0 : 1);
