import { expect, test } from 'bun:test';

import type { LineOp } from './lineDiff';
import { countChanges, diffLines, inlineRows, MAX_TABLE_CELLS, sideRows } from './lineDiff';

/** A diff as the reader sees it: a sign and the line, `=` for shared, `-` removed, `+` added. */
const shape = (ops: ReadonlyArray<LineOp>): Array<string> =>
  ops.map((op) => `${{ same: '=', del: '-', add: '+' }[op.type]} ${op.text}`);

// Bug: the diff the owner approves from shows a line as kept that was changed, drops a line, or
// numbers a line wrong, so the owner approves text that differs from what was shown. Tier: High
// (pure function behind an approval decision).
test.each<[string, string, string, Array<string>]>([
  ['both empty', '', '', []],
  ['identical', 'a\nb', 'a\nb', ['= a', '= b']],
  ['all added', '', 'a\nb', ['+ a', '+ b']],
  ['all removed', 'a\nb', '', ['- a', '- b']],
  ['a change in the middle', 'a\nb\nc', 'a\nx\nc', ['= a', '- b', '+ x', '= c']],
  ['a line inserted between two kept', 'a\nc', 'a\nb\nc', ['= a', '+ b', '= c']],
  ['a blank line kept as a line', 'a\n\nb', 'a\n\nB', ['= a', '= ', '- b', '+ B']],
  ['repeated lines match in order', 'x\nx\nx', 'x\nx', ['= x', '= x', '- x']],
])('diffLines: %s', (_name, before, after, expected) => {
  expect(shape(diffLines(before, after))).toEqual(expected);
});

// Bug: line numbers restart or skip across a change, so a note or a reading of "line 12" points
// at the wrong line. Tier: High (pure function).
test('every op carries the number of its line in the old and the new text', () => {
  const ops = diffLines('a\nb\nc', 'a\nx\ny\nc');
  expect(ops.map((op) => [op.oldNo, op.newNo])).toEqual([
    [1, 1],
    [2, null],
    [null, 2],
    [null, 3],
    [3, 4],
  ]);
  expect(countChanges(ops)).toEqual({ added: 2, removed: 1 });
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
