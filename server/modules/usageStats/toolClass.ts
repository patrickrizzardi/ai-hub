// cspell:words pytest

/*
 * What kind of Bash call a tool call is, for the Usage page's Tools tab (shared/validation/
 * UsageTools.ts), read from the call's label (claude/toolEvents.ts toolLabel: the command's first
 * line, secrets redacted, cut to TOOL_LABEL_MAX characters). A long command is classified from its
 * cut label, so a test command whose test runner sits past the 120th character is not a test run,
 * and a group or key read from a cut label ends where the label does. Ported from the approved
 * mockup (docs/mockups/usage.html isTestCmd, bashGroup and testKey).
 */

/*
 * A test run is a Bash call whose command runs a test suite or the project's checks: bun test,
 * bun run test, npm test, npm run test, yarn test, yarn run test, pytest, jest, vitest, cargo test or
 * go test standing as words of their own, alone or inside another command (docker compose exec or
 * run, sh -c "…", after cd … &&), or green-check.sh anywhere. The runner starts the line or follows
 * a space, a shell separator (; & |), a parenthesis or the quote that opens a -c script, and ends at
 * the same, at a quote or at the end of the line, so `bun run test:migrations`,
 * `cat vitest.config.ts`, `ls server/test` and `grep "bun test" docs` are not test runs.
 */
const TEST_RE =
  /(^|[\s;&|(]|-c\s+['"])(bun (run )?test|npm (run )?test|yarn (run )?test|pytest|jest|vitest|cargo test|go test)([\s;&|'")]|$)|green-check\.sh/;

export const isTestCommand = (command: string): boolean => TEST_RE.test(command);

const wordsOf = (command: string): Array<string> => {
  const trimmed = command.trim();
  return trimmed === '' ? [] : trimmed.split(/\s+/);
};

const PACKAGE_RUNNERS = new Set(['bun', 'npm', 'yarn']);
const WITH_SUBCOMMAND = new Set(['git', 'bun', 'npm', 'yarn', 'npx', 'cargo', 'go']);

/*
 * A Bash call's group: the program and its subcommand. A script run through bash or sh is its file
 * name (`bash scripts/x.sh` is x.sh); bash or sh with a flag first (`bash -c …`) is the shell itself.
 * docker compose is followed by its subcommand (docker compose exec), bun, npm and yarn run by the
 * script (bun run test), git, bun, npm, yarn, npx, cargo and go by their subcommand (git status), and
 * any other program stands alone (ls, cd). An empty command is ''.
 */
export const bashGroup = (command: string): string => {
  const [first = '', second, third] = wordsOf(command);
  if ((first === 'bash' || first === 'sh') && second !== undefined) {
    return second.startsWith('-') ? first : (second.split('/').pop() ?? second);
  }
  if (first === 'docker' && second === 'compose') {
    return third === undefined ? 'docker compose' : `docker compose ${third}`;
  }
  if (PACKAGE_RUNNERS.has(first) && second === 'run' && third !== undefined) {
    return `${first} run ${third}`;
  }
  if (WITH_SUBCOMMAND.has(first) && second !== undefined) return `${first} ${second}`;
  return first;
};

/*
 * A test command without the files and folders it names, so runs of one suite group together: every
 * word but the first that holds a / or a . is dropped (the word after bash is kept, since it is the
 * script that runs), and so is a bare --.
 */
export const testKey = (command: string): string => {
  const words = wordsOf(command);
  return words
    .filter((word, i) => i === 0 || words[i - 1] === 'bash' || !/[/.]/.test(word))
    .filter((word) => word !== '--')
    .join(' ');
};

/** The Bash columns of a call: both null for any other tool, testKey null unless it runs tests. */
export const bashColumns = (
  name: string,
  label: string,
): { bashGroup: string | null; testKey: string | null } =>
  name === 'Bash'
    ? { bashGroup: bashGroup(label), testKey: isTestCommand(label) ? testKey(label) : null }
    : { bashGroup: null, testKey: null };
