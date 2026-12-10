/*
 * The verification categories every project's manifest (manifest.ts) answers for: each is mapped to
 * the CI check that enforces it or marked n/a with a reason, and one left out makes the project not
 * ready for auto-merge. This list is data: a category is added or removed here and nowhere else.
 * The ids are the ones the Library's verification rule uses. `catches` is the one line saying what
 * a failure of the category means; `group` says whether it applies to every project ('core') or only
 * to one with a web UI ('webUi'), which marks those n/a.
 */

export interface VerificationCategory {
  id: string;
  group: 'core' | 'webUi';
  catches: string;
}

export const VERIFICATION_CATEGORIES: ReadonlyArray<VerificationCategory> = [
  { id: 'format', group: 'core', catches: "code that is not in the project formatter's output" },
  { id: 'lint', group: 'core', catches: 'code the project linter rejects' },
  { id: 'typecheck', group: 'core', catches: 'type errors the compiler or type checker finds' },
  {
    id: 'baseline-only-shrinks',
    group: 'core',
    catches: 'a lint, duplicate-code, dead-code or markdown baseline that grew',
  },
  {
    id: 'no-prose-comments',
    group: 'core',
    catches: 'prose comments in code files, which no test keeps true',
  },
  {
    id: 'import-boundaries',
    group: 'core',
    catches: "a module reaching into another module's internals",
  },
  {
    id: 'no-rule-bypass',
    group: 'core',
    catches: 'a lint or check disabled, or a suppression added, instead of fixing the cause',
  },
  { id: 'duplicate-code', group: 'core', catches: 'copy-pasted code above the project threshold' },
  { id: 'dead-code', group: 'core', catches: 'unused files, exports, dependencies or functions' },
  { id: 'spelling', group: 'core', catches: 'misspelled words in code, names and docs' },
  {
    id: 'stray-markdown',
    group: 'core',
    catches: 'a markdown file added where no rule or ask allows one',
  },
  { id: 'tests', group: 'core', catches: 'a failing test, or a required test missing' },
  {
    id: 'property-tests',
    group: 'core',
    catches: 'a rule of high-tier logic that no longer holds for generated inputs',
  },
  {
    id: 'ui-exploration',
    group: 'webUi',
    catches: 'a crash, error or dead end found by exploring the UI automatically',
  },
  {
    id: 'ui-proof',
    group: 'webUi',
    catches: 'a changed feature that no drive of the pull request visited (feature map plus drive)',
  },
  {
    id: 'infra-validators',
    group: 'core',
    catches: 'invalid Dockerfiles, workflows, compose or infrastructure files',
  },
];

// The category whose mapping turns on the hub's own proof: a feature map at the head, and every
// feature the pull request touches driven (decide.ts).
export const FEATURE_MAP_CATEGORY = 'ui-proof';
