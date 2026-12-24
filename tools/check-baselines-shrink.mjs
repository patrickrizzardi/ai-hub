import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const SUPPRESSIONS_PATH = 'oxlint-suppressions.json';
const MARKDOWN_BASELINE_PATH = 'markdown-baseline.txt';
const KNIP_BASELINE_PATH = 'knip-baseline.txt';
const JSCPD_PATH = '.jscpd.json';
const OXLINT_CONFIG_PATH = '.oxlintrc.json';
const OXLINT_BASE_COPY_PATH = '.oxlintrc.base-copy.json';
const OXLINT_BINARY_PATH = 'node_modules/.bin/oxlint';
const SWITCHED_ON_SEVERITIES = ['deny', 'error', 'warn', 1, 2];
const RULE_SWITCH_ON_PR_FILES = [
  OXLINT_CONFIG_PATH,
  SUPPRESSIONS_PATH,
  'package.json',
  'bun.lock',
  'bun.lockb',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
];
const RULE_SWITCH_ON_PR_FOLDER = 'tools/oxlint/';
const MAX_LISTED_FILES = 10;

const git = (...gitArguments) =>
  execFileSync('git', gitArguments, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const tryGit = (...gitArguments) => {
  try {
    return git(...gitArguments);
  } catch {
    return null;
  }
};

const resolveBaseRef = () => {
  const requested = process.argv[2] ?? process.env.BASE_REF;
  if (requested) return requested;
  const remoteDefault = tryGit('symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  if (remoteDefault) return remoteDefault;
  console.error(
    'No base branch to compare with: pass it as the first argument or set BASE_REF (for example origin/main).',
  );
  return process.exit(2);
};

const resolveMergeBase = (baseRef) => {
  const mergeBase = tryGit('merge-base', 'HEAD', baseRef);
  if (mergeBase) return mergeBase;
  console.error(
    `Cannot find a merge base of HEAD and "${baseRef}". Fetch the base branch with its history first (CI: fetch-depth 0, or git fetch origin <base>).`,
  );
  return process.exit(2);
};

const readAtBase = (mergeBase, filePath) =>
  tryGit('ls-tree', '--name-only', mergeBase, '--', filePath) === filePath
    ? execFileSync('git', ['show', `${mergeBase}:${filePath}`], { encoding: 'utf8' })
    : null;

const readHead = (filePath) => (existsSync(filePath) ? readFileSync(filePath, 'utf8') : null);

const parseJson = (text, label, problems) => {
  try {
    return JSON.parse(text);
  } catch {
    problems.push(
      `${label} is not valid JSON. Fix its syntax; deleting the file to get past this check is not a fix.`,
    );
    return null;
  }
};

const splitLines = (text) => text.split(/\r?\n/).filter((line) => line !== '');

const countsOf = (suppressions) =>
  Object.entries(suppressions).flatMap(([file, rules]) =>
    Object.entries(rules).map(([rule, entry]) => [`${file} :: ${rule}`, entry.count]),
  );

const isSwitchedOn = (setting) =>
  SWITCHED_ON_SEVERITIES.includes(Array.isArray(setting) ? setting[0] : setting);

const pluginRulesSwitchedOnIn = (configPath) => {
  const { rules = {} } = JSON.parse(readFileSync(configPath, 'utf8'));
  return Object.entries(rules)
    .filter(([, setting]) => isSwitchedOn(setting))
    .map(([rule]) => rule);
};

const listRulesSwitchedOn = (configPath) => {
  const printed = execFileSync(OXLINT_BINARY_PATH, ['--print-config', '-c', configPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { rules } = JSON.parse(printed);
  return new Set([
    ...Object.entries(rules)
      .filter(([, setting]) => isSwitchedOn(setting))
      .map(([rule]) => rule),
    ...pluginRulesSwitchedOnIn(configPath),
  ]);
};

const failListingRules = (error, label) => {
  const reason = `${error.stderr ?? ''}\n${error.stdout ?? ''}\n${error.message}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 3)
    .join(' ');
  console.error(
    `Cannot list the rules switched on in ${label} with "oxlint --print-config": ${reason}`,
  );
  return process.exit(2);
};

const failUnlessBaseCopyIsGitIgnored = () => {
  if (tryGit('check-ignore', '--quiet', OXLINT_BASE_COPY_PATH) !== null) return;
  console.error(
    `${OXLINT_BASE_COPY_PATH} is not git-ignored, so Prettier, cspell, jscpd and knip would read it while this check writes it. Add the line ${OXLINT_BASE_COPY_PATH} to .gitignore. Moving the copy into .cache/ is not a fix: oxlint resolves jsPlugins relative to the config file, so the copy would fail to load.`,
  );
  return process.exit(2);
};

const rulesSwitchedOnAtBase = (mergeBase) => {
  const baseConfigText = readAtBase(mergeBase, OXLINT_CONFIG_PATH);
  if (baseConfigText === null) return new Set();
  failUnlessBaseCopyIsGitIgnored();
  let rules = new Set();
  let failure = null;
  try {
    writeFileSync(OXLINT_BASE_COPY_PATH, baseConfigText);
    rules = listRulesSwitchedOn(OXLINT_BASE_COPY_PATH);
  } catch (error) {
    failure = error;
  } finally {
    rmSync(OXLINT_BASE_COPY_PATH, { force: true });
  }
  return failure === null ? rules : failListingRules(failure, `${OXLINT_CONFIG_PATH} at the base`);
};

const rulesSwitchedOnAtHead = () => {
  if (!existsSync(OXLINT_CONFIG_PATH)) return new Set();
  try {
    return listRulesSwitchedOn(OXLINT_CONFIG_PATH);
  } catch (error) {
    return failListingRules(error, `${OXLINT_CONFIG_PATH} (this branch)`);
  }
};

const growthsOf = (head, base) => {
  const baseCounts = new Map(countsOf(base));
  return countsOf(head)
    .map(([key, headCount]) => [key, baseCounts.get(key) ?? 0, headCount])
    .filter(([, baseCount, headCount]) => headCount > baseCount);
};

const checkSuppressions = (baseText, headText, mergeBase, problems) => {
  if (headText === null || baseText === null) return false;
  const head = parseJson(headText, `${SUPPRESSIONS_PATH} (this branch)`, problems);
  const base = parseJson(baseText, `${SUPPRESSIONS_PATH} (base)`, problems);
  if (head === null || base === null) return false;
  const growths = growthsOf(head, base);
  if (growths.length === 0) return false;
  const rulesOnAtBase = rulesSwitchedOnAtBase(mergeBase);
  const rulesOnAtHead = rulesSwitchedOnAtHead();
  let allowedGrowth = false;
  for (const [key, baseCount, headCount] of growths) {
    const rule = key.split(' :: ')[1];
    if (!rulesOnAtBase.has(rule) && rulesOnAtHead.has(rule)) {
      console.log(
        `${SUPPRESSIONS_PATH}: ${key} grew from ${baseCount} to ${headCount}. Allowed once: ${rule} is switched on in ${OXLINT_CONFIG_PATH} by this branch.`,
      );
      allowedGrowth = true;
      continue;
    }
    const reason = rulesOnAtBase.has(rule)
      ? `${rule} is already on at the base, so these are new violations (TypeScript Lint Protocol): fix their cause in the code.`
      : `${rule} is not switched on in ${OXLINT_CONFIG_PATH} by this branch, so this growth has no approved rule behind it: fix the violations in the code.`;
    problems.push(
      `${SUPPRESSIONS_PATH}: ${key} grew from ${baseCount} to ${headCount}. ${reason} A baseline may grow only for a rule this branch switches on in ${OXLINT_CONFIG_PATH}, with Chief's approval. Regenerating it with --suppress-all is not a fix.`,
    );
  }
  return allowedGrowth;
};

const changedFilesSince = (mergeBase) => {
  const changed = tryGit('diff', '--name-only', '--no-renames', '-z', mergeBase, 'HEAD');
  if (changed === null) {
    console.error(`Cannot list the files changed since ${mergeBase.slice(0, 12)} with "git diff".`);
    return process.exit(2);
  }
  return changed.split('\0').filter((file) => file !== '');
};

const isRuleSwitchOnPrFile = (file) =>
  RULE_SWITCH_ON_PR_FILES.includes(file) || file.startsWith(RULE_SWITCH_ON_PR_FOLDER);

const checkRuleSwitchOnScope = (mergeBase, problems) => {
  const otherFiles = changedFilesSince(mergeBase).filter((file) => !isRuleSwitchOnPrFile(file));
  if (otherFiles.length === 0) return;
  const listed = otherFiles.slice(0, MAX_LISTED_FILES).join(', ');
  const rest =
    otherFiles.length > MAX_LISTED_FILES ? ` and ${otherFiles.length - MAX_LISTED_FILES} more` : '';
  problems.push(
    `This branch switches a rule on and grows ${SUPPRESSIONS_PATH}, and it also changes ${otherFiles.length} other file(s): ${listed}${rest}. Switching a rule on and growing its baseline is its own PR, approved by Chief. Move the other changes to another PR. Growing the baseline inside feature work is not a fix.`,
  );
};

const checkLineBaseline = (baselinePath, baseText, headText, newEntryAdvice, problems) => {
  if (baseText === null) return;
  if (headText === null) {
    problems.push(
      `${baselinePath} was deleted. Restore it and fix the findings it lists; deleting a baseline to get past its check is not a fix.`,
    );
    return;
  }
  const baseEntries = new Set(splitLines(baseText));
  for (const entry of splitLines(headText)) {
    if (!baseEntries.has(entry)) {
      problems.push(`${baselinePath}: new entry ${entry}. ${newEntryAdvice}`);
    }
  }
};

const thresholdOf = (text, label, problems) => {
  if (text === null) return Number.POSITIVE_INFINITY;
  const config = parseJson(text, label, problems);
  if (config === null) return Number.NaN;
  if (config.threshold === undefined) return Number.POSITIVE_INFINITY;
  if (typeof config.threshold !== 'number') {
    problems.push(
      `${label}: threshold is not a number, so the check cannot compare it. Set it to a number: the duplication percentage, at or below the base's. Writing it as a string, or as any value the check cannot read, to get past the comparison is not a fix.`,
    );
    return Number.NaN;
  }
  return config.threshold;
};

const checkJscpdThreshold = (baseText, headText, problems) => {
  if (baseText === null) return;
  const baseThreshold = thresholdOf(baseText, `${JSCPD_PATH} (base)`, problems);
  const headThreshold = thresholdOf(headText, `${JSCPD_PATH} (this branch)`, problems);
  if (headThreshold > baseThreshold) {
    problems.push(
      headThreshold === Number.POSITIVE_INFINITY
        ? `${JSCPD_PATH}: threshold was removed (base: ${baseThreshold}). Set it back to ${baseThreshold} or lower; removing the limit is not a fix.`
        : `${JSCPD_PATH}: threshold rose from ${baseThreshold} to ${headThreshold}. This is new duplication (TypeScript Lint Protocol): remove the copied code by extracting it once. Raising the threshold is not a fix.`,
    );
  }
};

const jscpdThresholdCanRise = () => {
  const text = readHead(JSCPD_PATH);
  if (text === null) return false;
  try {
    return JSON.parse(text).threshold !== 0;
  } catch {
    return true;
  }
};

const nothingCanGrow =
  !existsSync(SUPPRESSIONS_PATH) &&
  !existsSync(MARKDOWN_BASELINE_PATH) &&
  !existsSync(KNIP_BASELINE_PATH) &&
  !jscpdThresholdCanRise();
if (nothingCanGrow) {
  console.log('No baseline to grow (no baseline files, jscpd threshold 0): nothing to compare.');
  process.exit(0);
}

const baseRef = resolveBaseRef();
const mergeBase = resolveMergeBase(baseRef);
console.log(`Comparing baselines with ${baseRef} at ${mergeBase.slice(0, 12)}.`);

const problems = [];
const allowedGrowth = checkSuppressions(
  readAtBase(mergeBase, SUPPRESSIONS_PATH),
  readHead(SUPPRESSIONS_PATH),
  mergeBase,
  problems,
);
if (allowedGrowth) checkRuleSwitchOnScope(mergeBase, problems);
checkLineBaseline(
  MARKDOWN_BASELINE_PATH,
  readAtBase(mergeBase, MARKDOWN_BASELINE_PATH),
  readHead(MARKDOWN_BASELINE_PATH),
  'This is a new stray markdown file (Hub Notes Protocol): delete it, or put its content in your report, on the card or in a hub note. Adding it to the list is not a fix.',
  problems,
);
checkLineBaseline(
  KNIP_BASELINE_PATH,
  readAtBase(mergeBase, KNIP_BASELINE_PATH),
  readHead(KNIP_BASELINE_PATH),
  'This is a new unused file, export, dependency or binary: delete the unused code. Adding it to the list is not a fix.',
  problems,
);
checkJscpdThreshold(readAtBase(mergeBase, JSCPD_PATH), readHead(JSCPD_PATH), problems);

for (const problem of problems) console.error(problem);
process.exit(problems.length === 0 ? 0 : 1);
