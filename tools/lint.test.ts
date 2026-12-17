import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SUPPRESSIONS_FILE = 'oxlint-suppressions.json';
const formattedSuppressions =
  '{\n  "debugger.ts": {\n    "no-debugger": {\n      "count": 1\n    }\n  }\n}\n';

describe('bun run lint', () => {
  test('Low: lint --fix strips the trailing newline from oxlint-suppressions.json and dirties every worktree', () => {
    const projectDirectory = mkdtempSync(join(tmpdir(), 'lint-suppressions-'));
    writeFileSync(
      join(projectDirectory, '.oxlintrc.json'),
      '{ "rules": { "no-debugger": "error" } }\n',
    );
    writeFileSync(join(projectDirectory, 'debugger.ts'), 'debugger;\nexport const answer = 1;\n');
    writeFileSync(join(projectDirectory, SUPPRESSIONS_FILE), formattedSuppressions);

    const lintResult = Bun.spawnSync(['bun', join(import.meta.dir, 'lint.mjs')], {
      cwd: projectDirectory,
    });

    expect(lintResult.exitCode).toBe(0);
    expect(readFileSync(join(projectDirectory, SUPPRESSIONS_FILE), 'utf8')).toBe(
      formattedSuppressions,
    );
  });
});
