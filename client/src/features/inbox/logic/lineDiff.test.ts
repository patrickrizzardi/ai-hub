import { expect, test } from 'bun:test';

import fc from 'fast-check';

import { assertProperty } from '@shared/utils/assertProperty';

import type { LineOp } from './lineDiff';
import {
  countChanges,
  diffLines,
  foldUnchanged,
  inlineRows,
  MAX_TABLE_CELLS,
  sideRows,
} from './lineDiff';

/** A diff as the reader sees it: a sign and the line, `=` for shared, `-` removed, `+` added. */
const shape = (ops: ReadonlyArray<LineOp>): Array<string> =>
  ops.map((op) => `${{ same: '=', del: '-', add: '+' }[op.type]} ${op.text}`);

const lineText = fc
  .array(fc.constantFrom('a', 'b', 'c', '', 'x y'), { maxLength: 12 })
  .map((lines) => lines.join('\n'));

const linesOf = (text: string): Array<string> => (text === '' ? [] : text.split('\n'));

const longestCommonSubsequence = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): number => {
  const table = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const row = table[i] ?? [];
      row[j] =
        a[i] === b[j]
          ? (table[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(table[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return table[0]?.[0] ?? 0;
};

// Bug: the diff the owner approves from shows a line as kept that was changed, drops a line, adds one
// that was not there, numbers a line wrong, or is longer than the smallest diff, so the owner approves
// text that differs from what was shown. Tier: High (pure function behind an approval decision).
test('High: a line diff that does not turn the old text into the new, numbers a line wrong, or is not the smallest', () => {
  assertProperty(
    fc.property(lineText, lineText, (before, after) => {
      const ops = diffLines(before, after);
      const rebuiltBefore = ops.filter((op) => op.type !== 'add').map((op) => op.text);
      const rebuiltAfter = ops.filter((op) => op.type !== 'del').map((op) => op.text);
      const oldNumbers = ops.flatMap((op) => (op.oldNo === null ? [] : [op.oldNo]));
      const newNumbers = ops.flatMap((op) => (op.newNo === null ? [] : [op.newNo]));
      const counts = countChanges(ops);
      const oldLines = linesOf(before);
      const newLines = linesOf(after);
      const shared = longestCommonSubsequence(oldLines, newLines);
      return (
        rebuiltBefore.join('\n') === before &&
        rebuiltAfter.join('\n') === after &&
        ops.every((op) => (op.type === 'add') === (op.oldNo === null)) &&
        ops.every((op) => (op.type === 'del') === (op.newNo === null)) &&
        oldNumbers.every((number, index) => number === index + 1) &&
        newNumbers.every((number, index) => number === index + 1) &&
        counts.removed === oldLines.length - shared &&
        counts.added === newLines.length - shared
      );
    }),
  );
});

// Bug: the side by side layout pairs a removed line with an unrelated added one, or loses the
// extra lines of the longer side; the inline layout puts an added line before the line it
// replaced. Tier: High (pure function that decides what rows are drawn).
test('a run of changes pairs removed with added lines side by side, and lists removed first inline', () => {
  const ops = diffLines('keep\nold1\nold2\nend', 'keep\nnew1\nend');
  expect(
    sideRows(ops).map((row) => [row.change, row.old?.text ?? null, row.next?.text ?? null]),
  ).toEqual([
    ['same', 'keep', 'keep'],
    ['changed', 'old1', 'new1'],
    ['changed', 'old2', null],
    ['same', 'end', 'end'],
  ]);
  expect(shape(inlineRows(ops))).toEqual(['= keep', '- old1', '- old2', '+ new1', '= end']);
});

// Bug: a long definition rewritten whole builds a table the size of its text squared and takes
// the page down. Tier: High (pure function on untrusted agent text; the memory bound is its contract).
test('a changed middle past the table limit is still a correct diff, shown removed then added', () => {
  const side = Math.ceil(Math.sqrt(MAX_TABLE_CELLS)) + 1;
  const before = Array.from({ length: side }, (_, index) => `old ${index}`);
  const after = Array.from({ length: side }, (_, index) => `new ${index}`);
  const ops = diffLines(
    ['head', ...before, 'tail'].join('\n'),
    ['head', ...after, 'tail'].join('\n'),
  );
  expect(countChanges(ops)).toEqual({ added: side, removed: side });
  expect(shape(ops).at(0)).toBe('= head');
  expect(shape(ops).at(-1)).toBe('= tail');
  expect(ops[1]?.type).toBe('del');
  expect(ops[side + 1]?.type).toBe('add');
});

const numberedLines = (count: number, replaced: ReadonlyArray<number> = []): string =>
  Array.from({ length: count }, (_, index) =>
    replaced.includes(index + 1) ? `changed ${index + 1}` : `line ${index + 1}`,
  ).join('\n');

const foldedShape = (before: string, after: string, openGaps: ReadonlySet<number> = new Set()) =>
  foldUnchanged(diffLines(before, after), openGaps).map((piece) =>
    piece.kind === 'gap'
      ? `${piece.open ? 'open ' : ''}gap ${piece.gap.firstNo}-${piece.gap.lastNo} (${piece.gap.count})`
      : `${piece.revealed ? 'revealed ' : ''}lines ${piece.ops.length}`,
  );

test.each<{
  name: string;
  changed: Array<number>;
  total: number;
  expected: Array<string>;
}>([
  {
    name: 'one change in the middle folds the lines above and below it past 3 of context',
    changed: [10],
    total: 20,
    expected: ['gap 1-6 (6)', 'lines 8', 'gap 14-20 (7)'],
  },
  {
    name: 'a run of exactly 3 unchanged lines between two changes stays shown',
    changed: [1, 11],
    total: 11,
    expected: ['lines 13'],
  },
  {
    name: 'a run of 4 unchanged lines between two changes folds',
    changed: [1, 12],
    total: 12,
    expected: ['lines 5', 'gap 5-8 (4)', 'lines 5'],
  },
  {
    name: 'a change in the first line has no gap above it',
    changed: [1],
    total: 12,
    expected: ['lines 5', 'gap 5-12 (8)'],
  },
])('High: $name', ({ changed, total, expected }) => {
  expect(foldedShape(numberedLines(total), numberedLines(total, changed))).toEqual(expected);
});

test('High: a gap that is opened shows its lines again, and only that gap', () => {
  const before = numberedLines(20);
  const after = numberedLines(20, [10]);
  expect(foldedShape(before, after, new Set([1]))).toEqual([
    'open gap 1-6 (6)',
    'revealed lines 6',
    'lines 8',
    'gap 14-20 (7)',
  ]);
});
