import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const OXLINT_BINARY = join(import.meta.dir, '..', '..', 'node_modules', '.bin', 'oxlint');
const PLUGIN_PATHS = [
  join(import.meta.dir, 'no-unlisted-timers.mjs'),
  join(import.meta.dir, 'no-rule-bypass.mjs'),
];

const fixtures: Record<string, string> = {
  'server/interval.ts': 'export const start = () => setInterval(() => {}, 1000);\n',
  'server/split-loop.ts': [
    'export const startSweep = () => {',
    '  const pass = async () => {',
    '    await Promise.resolve();',
    '    schedule();',
    '  };',
    '  const schedule = () => {',
    '    setTimeout(() => void pass(), 1000);',
    '  };',
    '  schedule();',
    '};',
    '',
  ].join('\n'),
  'server/debounce.ts':
    'export const later = (work: () => void) => setTimeout(() => { work(); }, 1000);\n',
  'server/disabled-inline.ts':
    '// oxlint-disable-next-line events/no-unlisted-timers\nexport const start = () => setInterval(() => {}, 1000);\n',
  'server/allowed.ts': 'export const sweepExpired = () => setInterval(() => {}, 1000);\n',
  'server/allowed-other-function.ts':
    'export const sweepExpired = () => 1;\nexport const pollOther = () => setInterval(() => {}, 1000);\n',
  'client/interval.ts': 'export const start = () => setInterval(() => {}, 1000);\n',
};

const ALLOWED_TIMER_ENTRY = {
  file: 'server/allowed.ts',
  function: 'sweepExpired',
  case: 'behaviour-about-time',
  reason: 'Expired rows are removed after a fixed age, so the clock is the point.',
};

const lintFixtures = (allowedTimers: Array<unknown>): { outputText: string; exitCode: number } => {
  const projectDirectory = mkdtempSync(join(tmpdir(), 'no-unlisted-timers-'));
  writeFileSync(
    join(projectDirectory, '.oxlintrc.json'),
    JSON.stringify({
      jsPlugins: PLUGIN_PATHS,
      rules: {
        'events/no-unlisted-timers': ['error', { allowedTimers }],
        'guard/no-rule-bypass': 'error',
      },
    }),
  );
  for (const [file, source] of Object.entries(fixtures)) {
    mkdirSync(dirname(join(projectDirectory, file)), { recursive: true });
    writeFileSync(join(projectDirectory, file), source);
  }
  const lintResult = Bun.spawnSync([OXLINT_BINARY, '.', '--config', '.oxlintrc.json'], {
    cwd: projectDirectory,
  });
  return {
    outputText: `${lintResult.stdout.toString()}${lintResult.stderr.toString()}`,
    exitCode: lintResult.exitCode,
  };
};

const reportedFilesOf = (outputText: string): Array<string> =>
  Object.keys(fixtures).filter((file) => outputText.includes(`${file}:`));

describe('events/no-unlisted-timers', () => {
  test('High: a new polling loop in server code gets past lint, or an inline disable hides one', () => {
    const { outputText } = lintFixtures([ALLOWED_TIMER_ENTRY]);

    expect(reportedFilesOf(outputText).sort()).toEqual([
      'server/allowed-other-function.ts',
      'server/disabled-inline.ts',
      'server/interval.ts',
      'server/split-loop.ts',
    ]);
    expect(outputText).toContain('run the work on the event that changes the state');
    expect(outputText).toContain('rule 15865');
    expect(outputText).toContain('"allowedTimers"');
    expect(outputText).toContain('adding an entry for work that has a trigger');
    expect(outputText).toContain('growing the baseline');
  });

  test('High: a timer rule 15865 allows is reported when its allow-list entry is missing', () => {
    const { outputText } = lintFixtures([]);

    expect(reportedFilesOf(outputText)).toContain('server/allowed.ts');
  });

  test('High: a malformed allow-list entry is accepted, so a timer is allowed with no stated reason', () => {
    const { outputText, exitCode } = lintFixtures([{ ...ALLOWED_TIMER_ENTRY, reason: '' }]);

    expect(exitCode).not.toBe(0);
    expect(outputText).toContain('reason');
  });
});
