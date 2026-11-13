import { describe, expect, test } from 'bun:test';
import { bashColumns, bashGroup, isTestCommand, testKey } from '../modules/usageStats/toolClass';

/*
 * What kind of Bash call a tool call is (modules/usageStats/toolClass.ts), the definitions the
 * Usage page's Tools tab counts test runs and command groups by. High tier (a classifier, pure):
 * a command wrongly taken for a test run, or one missed, puts a project's test time on the wrong
 * side of the line its owner is reading, with nothing on screen to show it. Three tables, one per
 * function, each case one boundary.
 */

describe('a test run', () => {
  // Bug caught, one per case: a runner missed when it sits inside docker compose, sh -c quotes or
  // after cd &&; the checks script not counted; a command that only mentions a runner or "test"
  // in a path, a file name, a script name or a word taken for a test run.
  test.each([
    ['bun test', true],
    ['bun test server/test/x.test.ts', true],
    ['bun run test', true],
    ['npm test', true],
    ['yarn run test -- --watch=false', true],
    ['pytest -q tests/', true],
    ['npx jest --runInBand', true],
    ['npx vitest run', true],
    ['cargo test --workspace', true],
    ['go test ./...', true],
    ['cd /work && bun run test', true],
    ['docker compose exec -T server bun run test', true],
    ['docker compose run --rm server bun test server/test/a.test.ts', true],
    ['docker compose exec -T server sh -c "bun run test"', true],
    ["docker compose exec -T server sh -c 'cd server && bun test x'", true],
    ['bash ~/.claude/scripts/green-check.sh /home/p/dev/hub', true],
    ['bun run test:migrations', false],
    ['ls server/test', false],
    ['cat vitest.config.ts', false],
    ['grep -rn "bun test" docs', false],
    ['git commit -m "add the test"', false],
    ['bun run testing', false],
    ['bun typecheck', false],
  ])('%p is %p', (command, want) => {
    expect(isTestCommand(command)).toBe(want);
  });
});

describe('a Bash group', () => {
  // Bug caught, one per case: a script grouped by its path (each checkout its own group) instead of
  // its file name; bash -c grouped as "-c"; docker compose, bun run and git grouped by the program
  // alone, or by more than the subcommand; a cut label grouped differently from the whole command.
  test.each([
    ['bash scripts/migrate-rehearse.sh --dry', 'migrate-rehearse.sh'],
    ['sh ./run.sh', 'run.sh'],
    ['bash -c "echo hi"', 'bash'],
    ['docker compose exec -T server bun run test', 'docker compose exec'],
    ['docker compose', 'docker compose'],
    ['bun run test --watch', 'bun run test'],
    ['bun install', 'bun install'],
    ['git status --short', 'git status'],
    ['ls -la', 'ls'],
    ['  git   log  ', 'git log'],
    ['', ''],
    [`git commit -m "${'x'.repeat(100)}`, 'git commit'],
  ])('%p is %p', (command, want) => {
    expect(bashGroup(command)).toBe(want);
  });
});

describe('a test key', () => {
  // Bug caught, one per case: runs of one suite split by the files they name (or by a bare --), the
  // script a bash line runs dropped as a path, or a flag with a dot (a version, a glob) dropped
  // while a flag without one is kept.
  test.each([
    ['bun test server/test/a.test.ts', 'bun test'],
    ['bun test server/test/a.test.ts server/test/b.test.ts', 'bun test'],
    ['docker compose exec -T server bun run test', 'docker compose exec -T server bun run test'],
    [
      'bash ~/.claude/scripts/green-check.sh /home/p/dev/hub',
      'bash ~/.claude/scripts/green-check.sh',
    ],
    [
      'bash ~/.claude/scripts/green-check.sh --lane test .',
      'bash ~/.claude/scripts/green-check.sh --lane test',
    ],
    ['yarn test -- --coverage', 'yarn test --coverage'],
    ['pytest -k slow tests/unit', 'pytest -k slow'],
    ['cargo test --features=a.b', 'cargo test'],
  ])('%p is %p', (command, want) => {
    expect(testKey(command)).toBe(want);
  });

  // Bug caught: a non-Bash call given a group, or a Bash call that runs no tests given a test key.
  test('only a Bash call has a group, and only a test run a key', () => {
    expect(bashColumns('Read', 'Read bun test')).toEqual({ bashGroup: null, testKey: null });
    expect(bashColumns('Bash', 'git status')).toEqual({ bashGroup: 'git status', testKey: null });
    expect(bashColumns('Bash', 'bun test a.ts')).toEqual({
      bashGroup: 'bun test',
      testKey: 'bun test',
    });
  });
});
