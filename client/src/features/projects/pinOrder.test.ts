import { expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { movedTo, pinnedIds } from './pinOrder';

const project = (id: number, pinPosition: number | null): Project =>
  ({ id, name: `p${id}`, pinPosition }) as Project;

const moves: ReadonlyArray<[string, Array<number>, number, number, Array<number>]> = [
  ['to the top', [1, 2, 3], 3, 0, [3, 1, 2]],
  ['to the bottom', [1, 2, 3], 1, 2, [2, 3, 1]],
  ['one place down', [1, 2, 3], 1, 1, [2, 1, 3]],
  ['past the end stays last', [1, 2, 3], 1, 9, [2, 3, 1]],
  ['before the start stays first', [1, 2, 3], 3, -1, [3, 1, 2]],
  ['an id that is not pinned changes nothing', [1, 2, 3], 9, 0, [1, 2, 3]],
];

test.each(moves)(
  'High: a move that drops, duplicates or overshoots an id breaks the saved list: moving %s',
  (_name, ids, id, target, expected) => {
    expect(movedTo(ids, id, target)).toEqual(expected);
  },
);

test('High: pinned rows in list order instead of pin order, or an unpinned project counted as pinned', () => {
  expect(pinnedIds([project(1, null), project(2, 1), project(3, 0), project(4, 2)])).toEqual([
    3, 2, 4,
  ]);
});
