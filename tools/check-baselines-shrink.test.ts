import { describe, expect, test } from 'bun:test';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPOSITORY_ROOT = join(import.meta.dir, '..');
const SCRIPT_PATH = join(import.meta.dir, 'check-baselines-shrink.mjs');
const JS_PLUGIN_PATH = join(import.meta.dir, 'oxlint', 'no-prose-comments.mjs');
const PLUGIN_RULE = 'local/no-prose-comments';
const GROWN_SUPPRESSIONS = JSON.stringify({ 'a.ts': { [PLUGIN_RULE]: { count: 1 } } });

const configWith = (ruleSetting: Record<string, string>): string =>
  JSON.stringify({ jsPlugins: [JS_PLUGIN_PATH], rules: ruleSetting });

const runGit = (directory: string, ...gitArguments: Array<string>): void => {
  const result = Bun.spawnSync(
    ['git', '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...gitArguments],
    { cwd: directory },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
};

const checkGrowthAgainstBase = (baseRuleSetting: Record<string, string>): number => {
  const directory = mkdtempSync(join(tmpdir(), 'baselines-plugin-rules-'));
  symlinkSync(join(REPOSITORY_ROOT, 'node_modules'), join(directory, 'node_modules'));
  writeFileSync(join(directory, '.gitignore'), 'node_modules\n.oxlintrc.base-copy.json\n');
  writeFileSync(join(directory, '.oxlintrc.json'), configWith(baseRuleSetting));
  writeFileSync(join(directory, 'oxlint-suppressions.json'), '{}');
  runGit(directory, 'init', '-q', '-b', 'main');
  runGit(directory, 'add', '.');
  runGit(directory, 'commit', '-q', '-m', 'base');
  runGit(directory, 'checkout', '-q', '-b', 'feature');
  writeFileSync(join(directory, '.oxlintrc.json'), configWith({ [PLUGIN_RULE]: 'error' }));
  writeFileSync(join(directory, 'oxlint-suppressions.json'), GROWN_SUPPRESSIONS);
  runGit(directory, 'add', '.');
  runGit(directory, 'commit', '-q', '-m', 'switch rule on');
  return Bun.spawnSync(['bun', SCRIPT_PATH, 'main'], { cwd: directory }).exitCode;
};

describe('bun tools/check-baselines-shrink.mjs', () => {
  test('High: oxlint --print-config omits JS-plugin rules, so their first baseline is refused and later growth is let through', () => {
    expect(checkGrowthAgainstBase({})).toBe(0);
    expect(checkGrowthAgainstBase({ [PLUGIN_RULE]: 'error' })).toBe(1);
  });
});
