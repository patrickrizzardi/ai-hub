import { expect, test } from 'bun:test';
import {
  anyRangeIntersects,
  baseRangeOfHunk,
  normalizeRanges,
  parseHunkHeader,
  rangesIntersect,
} from './ranges';

/*
 * The range math under the live collisions. High tier (pure math): a wrong range makes a real
 * conflict read "different lines", or a safe pair read "same lines", for every file of every
 * worktree.
 */

test.each([
  ['@@ -12,3 +14,5 @@ function x()', { oldStart: 12, oldCount: 3, newStart: 14, newCount: 5 }],
  ['@@ -2 +2 @@', { oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }],
  ['@@ -3,0 +4 @@ c', { oldStart: 3, oldCount: 0, newStart: 4, newCount: 1 }],
  ['@@ -0,0 +1,7 @@', { oldStart: 0, oldCount: 0, newStart: 1, newCount: 7 }],
  ['@@ -5,2 +4,0 @@', { oldStart: 5, oldCount: 2, newStart: 4, newCount: 0 }],
])(
  'High: a hunk header %s is read whole (bug: a count that is left out being read as 0 (git leaves out ",1"), or a header read from the wrong side (old and new swapped))',
  (line, hunk) => {
    expect(parseHunkHeader(line)).toEqual(hunk);
  },
);

test.each(['', '+@@ -1 +1 @@', 'diff --git a/x b/x', '@@ -a +b @@', ' @@ -1 +1 @@'])(
  'the line %j is not a hunk header',
  (line) => {
    expect(parseHunkHeader(line)).toBeNull();
  },
);

test.each([
  [{ oldStart: 12, oldCount: 3, newStart: 12, newCount: 3 }, [12, 14]],
  [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }, [2, 2]],
  [{ oldStart: 3, oldCount: 0, newStart: 4, newCount: 5 }, [3, 3]],
  [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 7 }, [0, 0]],
  [{ oldStart: 5, oldCount: 2, newStart: 4, newCount: 0 }, [5, 6]],
])(
  "High: the base lines of %j are %j (bug: an insertion given a range of its own length (it has no base line), a deletion's range that stops one line short, and the top-of-file insertion given a negative start)",
  (hunk, range) => {
    expect(baseRangeOfHunk(hunk)).toEqual(range as [number, number]);
  },
);

test.each([
  [[3, 5], [5, 8], true],
  [[3, 5], [6, 8], false],
  [[6, 8], [3, 5], false],
  [[3, 9], [5, 6], true],
  [[5, 6], [3, 9], true],
  [[4, 4], [4, 4], true],
  [[0, 0], [0, 0], true],
  [[0, 0], [1, 1], false],
])(
  'High: ranges %j and %j intersect: %p (bug: an off-by-one at the ends (ranges that touch but share no line are not an overlap) and a range inside another not counting)',
  (a, b, intersect) => {
    expect(rangesIntersect(a as [number, number], b as [number, number])).toBe(intersect);
  },
);

test('High: normalizing sorts, merges overlaps and keeps ranges that only touch apart (bug: touching ranges merged (they share no line), overlapping ones left apart, an unsorted input kept unsorted, and the input array changed under the caller)', () => {
  const input: Array<[number, number]> = [
    [10, 12],
    [3, 5],
    [4, 7],
    [8, 9],
    [11, 20],
  ];
  const before = JSON.stringify(input);

  expect(normalizeRanges(input)).toEqual([
    [3, 7],
    [8, 9],
    [10, 20],
  ]);
  expect(JSON.stringify(input)).toBe(before);
  expect(normalizeRanges([])).toEqual([]);
});

test.each([
  [[[1, 2]], [[3, 4]], false],
  [[[1, 10]], [[3, 4]], true],
  [
    [
      [1, 2],
      [20, 30],
    ],
    [
      [5, 6],
      [25, 26],
    ],
    true,
  ],
  [
    [
      [1, 2],
      [20, 30],
    ],
    [
      [5, 6],
      [31, 40],
    ],
    false,
  ],
  [
    [[1, 100]],
    [
      [5, 6],
      [50, 60],
      [200, 210],
    ],
    true,
  ],
  [[], [[1, 2]], false],
  [[[1, 2]], [], false],
])(
  'High: lists %j and %j share a line: %p (bug: a two-pointer walk that advances the wrong side and so misses an overlap hiding behind a long range, or finds one between lists that have none)',
  (a, b, shared) => {
    expect(anyRangeIntersects(a as Array<[number, number]>, b as Array<[number, number]>)).toBe(
      shared,
    );
  },
);
