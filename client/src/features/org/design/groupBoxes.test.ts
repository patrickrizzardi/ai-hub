import { expect, test } from 'bun:test';

import type { OrgGroup } from '../api/types';
import { SEAT_H, SEAT_W } from '../logic/chart';
import { GROUP_LABEL_H, GROUP_PAD, groupBoxes } from './groupBoxes';

const stamp = '2026-10-29T12:00:00.000Z';
const group = (id: number, name: string): OrgGroup => ({
  id,
  name,
  projectIds: [],
  createdAt: stamp,
  updatedAt: stamp,
});
const groups = [group(1, 'Research'), group(2, 'Empty')];

// Bug: the box is the wrong size or place for its seats, does not follow a dragged seat, or an
// ungrouped seat or an empty group draws a box. Tier: Low (presentation), but it is pure math the
// whole feature's look rests on, so it is checked as one table.
test.each([
  {
    name: 'one seat: the seat plus padding, with the label strip on top',
    seats: [{ groupId: 1, x: 100, y: 200 }],
    expected: [
      {
        id: 1,
        name: 'Research',
        x: 100 - GROUP_PAD,
        y: 200 - GROUP_PAD - GROUP_LABEL_H,
        w: SEAT_W + 2 * GROUP_PAD,
        h: SEAT_H + 2 * GROUP_PAD + GROUP_LABEL_H,
      },
    ],
  },
  {
    name: 'several seats: their bounding rectangle, ungrouped seats ignored',
    seats: [
      { groupId: 1, x: 40, y: 200 },
      { groupId: 1, x: 400, y: 320 },
      { groupId: null, x: 9000, y: 9000 },
    ],
    expected: [
      {
        id: 1,
        name: 'Research',
        x: 40 - GROUP_PAD,
        y: 200 - GROUP_PAD - GROUP_LABEL_H,
        w: 400 + SEAT_W - 40 + 2 * GROUP_PAD,
        h: 320 + SEAT_H - 200 + 2 * GROUP_PAD + GROUP_LABEL_H,
      },
    ],
  },
  {
    name: 'a drag moving a seat grows and moves the box with it',
    seats: [
      { groupId: 1, x: 40, y: 200 },
      { groupId: 1, x: 40, y: 80 },
    ],
    expected: [
      {
        id: 1,
        name: 'Research',
        x: 40 - GROUP_PAD,
        y: 80 - GROUP_PAD - GROUP_LABEL_H,
        w: SEAT_W + 2 * GROUP_PAD,
        h: 200 + SEAT_H - 80 + 2 * GROUP_PAD + GROUP_LABEL_H,
      },
    ],
  },
  { name: 'no seat in any group: no box, an empty group draws nothing', seats: [], expected: [] },
])('$name', ({ seats, expected }) => {
  expect(groupBoxes(groups, seats)).toEqual(expected);
});
