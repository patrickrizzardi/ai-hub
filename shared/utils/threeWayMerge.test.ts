import { describe, expect, test } from 'bun:test';
import { mergeField, mergeFields, sameValue } from './threeWayMerge';
import type { FieldKind } from './threeWayMerge';

/*
 * The three-way merge decides what an owner sees on a Library change card and which requests are
 * folded or sent back to their author.
 */

const lines = (...rows: Array<string>): string => rows.join('\n');

describe('mergeField scalar', () => {
  test.each([
    ['neither side changed', 'a', 'a', 'a', 'a', false],
    ['only ours changed', 'a', 'b', 'a', 'b', false],
    ['only theirs changed', 'a', 'a', 'c', 'c', false],
    ['both changed to the same value', 'a', 'b', 'b', 'b', false],
    ['both changed differently keeps ours', 'a', 'b', 'c', 'b', true],
    [
      'an object is compared whole',
      { by: 'ALWAYS' },
      { by: 'ALWAYS' },
      { by: 'GLOB' },
      { by: 'GLOB' },
      false,
    ],
    ['null against a value is a change', null, 'x', null, 'x', false],
  ])(
    "High: %s (bug: a change from one side silently lost, or one side's text silently winning over a clashing edit)",
    (_name, base, ours, theirs, value, clashes) => {
      const merged = mergeField({ field: 'f', kind: 'scalar', base, ours, theirs });
      expect([merged.value, merged.clash !== null]).toEqual([value, clashes]);
    },
  );
});

describe('mergeField set', () => {
  test.each([
    [
      'one side changed: that side as it is, order kept',
      [1, 2, 3],
      [3, 2, 1],
      [1, 2, 3],
      [3, 2, 1],
    ],
    ['both added different members', [1], [1, 2], [1, 3], [1, 2, 3]],
    ['one added and the other removed', [1, 2], [1, 2, 3], [2], [2, 3]],
    ['both removed the same member', [1, 2], [2], [2], [2]],
    ['both added the same member once', [1], [1, 4], [1, 4, 5], [1, 4, 5]],
    ['from empty', [], [7], [8], [7, 8]],
    [
      'a member one side removed stays removed whatever the other keeps',
      [1, 2],
      [1],
      [1, 2, 9],
      [1, 9],
    ],
  ])(
    'High: %s (bug: a change from one side silently lost)',
    (_name, base, ours, theirs, merged) => {
      const result = mergeField({ field: 'f', kind: 'set', base, ours, theirs });
      expect([result.value, result.clash]).toEqual([merged, null]);
    },
  );
});

describe('mergeField text', () => {
  const base = lines('one', 'two', 'three', 'four', 'five', 'six');
  test.each([
    [
      'edits on lines apart both stand',
      lines('ONE', 'two', 'three', 'four', 'five', 'six'),
      lines('one', 'two', 'three', 'four', 'five', 'SIX'),
      lines('ONE', 'two', 'three', 'four', 'five', 'SIX'),
      0,
    ],
    [
      'a line added by one side and another edited by the other',
      lines('one', 'two', 'new', 'three', 'four', 'five', 'six'),
      lines('one', 'two', 'three', 'four', 'FIVE', 'six'),
      lines('one', 'two', 'new', 'three', 'four', 'FIVE', 'six'),
      0,
    ],
    [
      'the same line edited the same way once',
      lines('one', 'TWO', 'three', 'four', 'five', 'six'),
      lines('one', 'TWO', 'three', 'four', 'five', 'six'),
      lines('one', 'TWO', 'three', 'four', 'five', 'six'),
      0,
    ],
    [
      'the same line edited differently clashes and keeps ours',
      lines('one', 'two!', 'three', 'four', 'five', 'six'),
      lines('one', 'two?', 'three', 'four', 'five', 'six'),
      lines('one', 'two!', 'three', 'four', 'five', 'six'),
      1,
    ],
    [
      'a line deleted by one side and edited by the other clashes',
      lines('one', 'three', 'four', 'five', 'six'),
      lines('one', 'TWO', 'three', 'four', 'five', 'six'),
      lines('one', 'three', 'four', 'five', 'six'),
      1,
    ],
    [
      'neighbouring lines edited differently clash (touching edits)',
      lines('one', 'TWO', 'three', 'four', 'five', 'six'),
      lines('one', 'two', 'THREE', 'four', 'five', 'six'),
      lines('one', 'TWO', 'three', 'four', 'five', 'six'),
      1,
    ],
    [
      'lines added at the end by both clash',
      lines('one', 'two', 'three', 'four', 'five', 'six', 'ours'),
      lines('one', 'two', 'three', 'four', 'five', 'six', 'theirs'),
      lines('one', 'two', 'three', 'four', 'five', 'six', 'ours'),
      1,
    ],
    [
      'two separate clashes are two hunks',
      lines('A', 'two', 'three', 'four', 'five', 'F'),
      lines('B', 'two', 'three', 'four', 'five', 'G'),
      lines('A', 'two', 'three', 'four', 'five', 'F'),
      2,
    ],
  ])(
    "High: %s (bug: a change from one side silently lost, one side's text silently winning over a clashing edit, or a clash reported where the two sides edited different lines)",
    (_name, ours, theirs, value, hunks) => {
      const merged = mergeField({ field: 'content', kind: 'text', base, ours, theirs });
      expect([merged.value, merged.clash?.hunks.length ?? 0]).toEqual([value, hunks]);
    },
  );

  test("High: a clash names the hunk by its first base line and both sides (bug: one side's text silently winning over a clashing edit)", () => {
    const merged = mergeField({
      field: 'content',
      kind: 'text',
      base: lines('a', 'b', 'c'),
      ours: lines('a', 'B1', 'c'),
      theirs: lines('a', 'B2', 'c'),
    });
    expect(merged.clash?.hunks).toEqual([{ baseLine: 2, ours: 'B1', theirs: 'B2' }]);
  });

  test.each([
    ['an empty base filled by one side', '', 'text', '', 'text'],
    ['both sides emptying the text', 'text', '', '', ''],
    ['no trailing newline against one', 'a\nb', 'a\nb\n', 'a\nb', 'a\nb\n'],
  ])('High: %s (bug: a change from one side silently lost)', (_name, from, ours, theirs, value) => {
    expect(mergeField({ field: 'content', kind: 'text', base: from, ours, theirs }).value).toBe(
      value,
    );
  });
});

describe('mergeFields', () => {
  const kinds: Record<string, FieldKind> = { name: 'scalar', content: 'text', roleIds: 'set' };

  test("High: each field merges by its kind and a clash on one leaves the others merged (bug: a change from one side silently lost, or one side's text silently winning over a clashing edit)", () => {
    const base = { name: 'n', content: 'a\nb\nc', roleIds: [1] };
    const ours = { name: 'n2', content: 'a\nb\nc', roleIds: [1, 2] };
    const theirs = { name: 'n3', content: 'a\nb\nC', roleIds: [1, 3] };
    const merged = mergeFields(kinds, base, ours, theirs);
    expect(merged.result).toEqual({ name: 'n2', content: 'a\nb\nC', roleIds: [1, 2, 3] });
    expect(merged.clashes.map(({ field }) => field)).toEqual(['name']);
  });

  test("High: a create merges from an empty base: different values clash, one side filled does not (bug: a change from one side silently lost, or one side's text silently winning over a clashing edit)", () => {
    const merged = mergeFields(
      kinds,
      null,
      { name: 'n', content: 'x', roleIds: [] },
      { name: 'n', content: 'y', roleIds: [4] },
    );
    expect(merged.result).toEqual({ name: 'n', content: 'x', roleIds: [4] });
    expect(merged.clashes.map(({ field }) => field)).toEqual(['content']);
  });
});

describe('sameValue', () => {
  test.each([
    [{ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }, true],
    [{ a: 1 }, { a: 1, b: undefined }, false],
    [[1, 2], [2, 1], false],
    [null, {}, false],
  ])('High: %j vs %j (bug: a change from one side silently lost)', (a, b, same) => {
    expect(sameValue(a, b)).toBe(same);
  });
});
