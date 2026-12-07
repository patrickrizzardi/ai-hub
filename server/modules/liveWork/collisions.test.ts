import { expect, test } from 'bun:test';
import { collisionsOf } from './collisions';
import type { CollidingFile } from './collisions';

/*
 * Which paths two worktrees both changed, and whether on the same lines. High tier (pure math): the
 * mixing desk's warning that two agents are about to conflict is only as good as this.
 */

const file = (
  path: string,
  ranges: Array<[number, number]>,
  more: Partial<CollidingFile> = {},
): CollidingFile => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  baseRanges: ranges,
  binary: false,
  ...more,
});

// Catches: a collision reported for a path only one worktree changed, or for two different paths.
test('a path changed in one worktree is no collision', () => {
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('a.ts', [[1, 2]])] },
      { worktreeId: 2, files: [file('b.ts', [[1, 2]])] },
    ]),
  ).toEqual([]);
});

// Catches: overlap judged on the file and not the lines, so two agents in different parts of a file
// read as a conflict (or the reverse).
test('the same path on different lines is differentLines, and on a shared line sameLines', () => {
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('a.ts', [[1, 3]])] },
      { worktreeId: 2, files: [file('a.ts', [[10, 12]])] },
    ]),
  ).toEqual([{ path: 'a.ts', worktreeIds: [1, 2], overlap: 'differentLines' }]);
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('a.ts', [[1, 3]])] },
      { worktreeId: 2, files: [file('a.ts', [[3, 12]])] },
    ]),
  ).toEqual([{ path: 'a.ts', worktreeIds: [1, 2], overlap: 'sameLines' }]);
});

// Catches: ranges that only touch (3-4 and 5-6) read as shared.
test('ranges that touch without sharing a line are differentLines', () => {
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('a.ts', [[3, 4]])] },
      { worktreeId: 2, files: [file('a.ts', [[5, 6]])] },
    ])[0]?.overlap,
  ).toBe('differentLines');
});

// Catches: an add/add conflict (a path absent from the base that two worktrees both made) reported
// as different lines because an added file has no base lines.
test.each([
  ['both added', 'added', 'added'],
  ['one added', 'added', 'modified'],
  ['the other added', 'modified', 'added'],
] as const)('%s is sameLines whatever the ranges', (_name, first, second) => {
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('n.ts', [[1, 1]], { status: first })] },
      { worktreeId: 2, files: [file('n.ts', [[9, 9]], { status: second })] },
    ]),
  ).toEqual([{ path: 'n.ts', worktreeIds: [1, 2], overlap: 'sameLines' }]);
});

// Catches: a binary file, which has no ranges, reading as different lines though git cannot merge it.
test('a binary file changed on either side is sameLines', () => {
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('i.png', [], { binary: true })] },
      { worktreeId: 2, files: [file('i.png', [[1, 5]])] },
    ])[0]?.overlap,
  ).toBe('sameLines');
});

// Catches: a deleted file, whose range is the whole base file, not meeting an edit inside it.
test('a deleted file collides on the lines the other worktree edited', () => {
  expect(
    collisionsOf([
      { worktreeId: 1, files: [file('d.ts', [[1, 40]], { status: 'deleted' })] },
      { worktreeId: 2, files: [file('d.ts', [[20, 21]])] },
    ])[0]?.overlap,
  ).toBe('sameLines');
});

// Catches: three worktrees judged by the first pair only (the overlap is between the second and the
// third), ids left unsorted, paths left unsorted.
test('three worktrees: any overlapping pair makes sameLines, ids ascending, paths sorted', () => {
  const collisions = collisionsOf([
    { worktreeId: 9, files: [file('z.ts', [[50, 60]]), file('b.ts', [[1, 2]])] },
    { worktreeId: 3, files: [file('z.ts', [[1, 2]]), file('b.ts', [[5, 6]])] },
    { worktreeId: 5, files: [file('z.ts', [[55, 56]])] },
  ]);

  expect(collisions).toEqual([
    { path: 'b.ts', worktreeIds: [3, 9], overlap: 'differentLines' },
    { path: 'z.ts', worktreeIds: [3, 5, 9], overlap: 'sameLines' },
  ]);
});

// Catches: ranges given unsorted or overlapping (the contract only promises hunks) breaking the walk.
test('unsorted ranges are still compared correctly', () => {
  expect(
    collisionsOf([
      {
        worktreeId: 1,
        files: [
          file('a.ts', [
            [30, 31],
            [1, 2],
          ]),
        ],
      },
      { worktreeId: 2, files: [file('a.ts', [[2, 2]])] },
    ])[0]?.overlap,
  ).toBe('sameLines');
});

test('no worktrees, and worktrees with no files, make no collisions', () => {
  expect(collisionsOf([])).toEqual([]);
  expect(
    collisionsOf([
      { worktreeId: 1, files: [] },
      { worktreeId: 2, files: [] },
    ]),
  ).toEqual([]);
});
