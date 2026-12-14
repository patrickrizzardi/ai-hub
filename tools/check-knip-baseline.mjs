import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const BASELINE_PATH = 'knip-baseline.txt';
const KNIP_BINARY_PATH = 'node_modules/.bin/knip';
const KNIP_OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;
const PRUNE_FLAG = '--prune';
const FIRST_BASELINE_FLAG = '--create-first-baseline';
const NOT_A_FINDING_FIELDS = ['file'];

const splitLines = (text) => text.split(/\r?\n/).filter((line) => line !== '');

const runKnip = () => {
  const result = spawnSync(KNIP_BINARY_PATH, ['--reporter', 'json', '--no-progress'], {
    encoding: 'utf8',
    maxBuffer: KNIP_OUTPUT_LIMIT_BYTES,
  });
  if (result.error) {
    console.error(
      `Cannot run ${KNIP_BINARY_PATH}: ${result.error.message}. Run bun install first.`,
    );
    return process.exit(2);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    const reason = `${result.stderr}\n${result.stdout}`.trim().split('\n').slice(0, 5).join(' ');
    console.error(`knip did not print JSON (exit ${result.status}): ${reason}`);
    return process.exit(2);
  }
};

const findingName = (finding) =>
  finding.name ?? finding.symbols?.map((symbol) => symbol.name).join('|');

const keysOfReport = (report) => {
  const keys = new Set();
  for (const issue of report.issues) {
    for (const [field, findings] of Object.entries(issue)) {
      if (NOT_A_FINDING_FIELDS.includes(field) || !Array.isArray(findings)) continue;
      for (const finding of findings) keys.add(`${field} ${issue.file} ${findingName(finding)}`);
    }
  }
  return [...keys].sort();
};

const readBaseline = () =>
  existsSync(BASELINE_PATH) ? splitLines(readFileSync(BASELINE_PATH, 'utf8')) : [];

const writeBaseline = (keys) =>
  writeFileSync(BASELINE_PATH, keys.length === 0 ? '' : `${keys.join('\n')}\n`);

const currentKeys = keysOfReport(runKnip());

if (process.argv.includes(FIRST_BASELINE_FLAG)) {
  if (existsSync(BASELINE_PATH)) {
    console.error(
      `${BASELINE_PATH} already exists. Delete the unused code instead of regenerating the baseline; use ${PRUNE_FLAG} to drop entries that are fixed.`,
    );
    process.exit(2);
  }
  writeBaseline(currentKeys);
  console.log(`Wrote ${currentKeys.length} entries to ${BASELINE_PATH}.`);
  process.exit(0);
}

const baselineKeys = readBaseline();
const current = new Set(currentKeys);
const baseline = new Set(baselineKeys);
const newFindings = currentKeys.filter((key) => !baseline.has(key));
const fixedEntries = baselineKeys.filter((key) => !current.has(key));

if (process.argv.includes(PRUNE_FLAG) && newFindings.length === 0) {
  writeBaseline(baselineKeys.filter((key) => current.has(key)));
  console.log(`Removed ${fixedEntries.length} fixed entries from ${BASELINE_PATH}.`);
  process.exit(0);
}

for (const key of newFindings) {
  console.error(
    `knip: new finding "${key}". Fix the root cause: delete the unused file, export, dependency or binary use (or wire the real entry into knip.json if it runs at runtime). Adding it to ${BASELINE_PATH}, ignoring it in knip.json or exporting it from a test does not count.`,
  );
}
for (const key of fixedEntries) {
  console.error(
    `knip: "${key}" is in ${BASELINE_PATH} but knip no longer reports it. Remove the entry (bun run knip -- ${PRUNE_FLAG}).`,
  );
}
process.exit(newFindings.length + fixedEntries.length === 0 ? 0 : 1);
