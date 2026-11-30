import { expect, test } from 'bun:test';

import type { PlainDiffChange } from '@/components/ui/DiffRows';

import { parseDiff } from './diffLines';

// Bug: a file header (--- / +++) drawn as a removed or added line, or a "-" line drawn as context,
// misleads a reader about what changed. Tier: High (parser).
const cases: ReadonlyArray<readonly [string, PlainDiffChange, string]> = [
  ['-old line', 'removed', 'old line'],
  ['+new line', 'added', 'new line'],
  ['--- a/src/cart.ts', 'file', '--- a/src/cart.ts'],
  ['+++ b/src/cart.ts', 'file', '+++ b/src/cart.ts'],
  ['diff --git a/x b/x', 'file', 'diff --git a/x b/x'],
  ['index 1a2b3c..4d5e6f 100644', 'file', 'index 1a2b3c..4d5e6f 100644'],
  ['\\ No newline at end of file', 'file', '\\ No newline at end of file'],
  ['@@ -1,3 +1,4 @@ fn()', 'hunk', '@@ -1,3 +1,4 @@ fn()'],
  ['  indented context', 'same', ' indented context'],
  ['no leading space', 'same', 'no leading space'],
  ['', 'same', ''],
  ['-', 'removed', ''],
  ['+', 'added', ''],
];

test.each(cases)('classifies %j as %s', (line, change, text) => {
  expect(parseDiff(line)).toEqual([{ change, text }]);
});

test('a multi-line diff keeps its lines in order', () => {
  expect(parseDiff('@@ -1 +1 @@\n-a\n+b').map((line) => line.change)).toEqual([
    'hunk',
    'removed',
    'added',
  ]);
});
