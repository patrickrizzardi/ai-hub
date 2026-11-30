import { expect, test } from 'bun:test';

import type { Drawing } from './chart';
import type { DrawingScene } from './chart';
import {
  chartDepth,
  checkLine,
  dropRefusal,
  faultsAdded,
  lineChangeRefusal,
  movedGroup,
  OWNER,
  ownerBox,
  lineKey,
  placeSeats,
  sceneOf,
  touchedBy,
  unattachedByRemoving,
  unattachedIds,
} from './chart';

const seat = (id: number, x: number, y: number): Drawing['seats'][number] => ({
  id,
  name: `Seat ${id}`,
  x,
  y,
});

// 1 → 2 → 3 down the left, 4 alone on the right and reporting to the owner, 5 alone below it
const chart: Drawing = {
  seats: [seat(1, 0, 200), seat(2, 0, 400), seat(3, 0, 600), seat(4, 400, 200), seat(5, 400, 600)],
  lines: [
    { id: 10, fromSeatId: 1, toSeatId: 2, kind: 'delegate' },
    { id: 11, fromSeatId: 2, toSeatId: 3, kind: 'delegate' },
  ],
  ownerLines: [{ id: 90, seatId: 4 }],
};

// a seat that already has a leader: the line from the owner is not a second one
const delegated: Drawing = {
  seats: [seat(1, 0, 200), seat(2, 400, 400)],
  lines: [{ id: 10, fromSeatId: 1, toSeatId: 2, kind: 'delegate' }],
  ownerLines: [],
};

// the same chart with seat 4 leading seat 5: seat 4 is level 1 and heads a chain of its own
const twoTrees: Drawing = {
  ...chart,
  lines: [...chart.lines, { id: 12, fromSeatId: 4, toSeatId: 5, kind: 'delegate' }],
};

type Row = [string, Parameters<typeof checkLine>[1], string | 'ok', Drawing?];

const rows: Array<Row> = [
  ['a delegate loop', { from: 3, to: 1, kind: 'delegate' }, 'Makes a loop'],
  [
    'a second leader onto a seat that has one, which adds it',
    { from: 4, to: 2, kind: 'delegate' },
    'ok',
  ],
  [
    'a delegate to a seat above, which routes round the chart',
    { from: 5, to: 4, kind: 'delegate' },
    'ok',
  ],
  [
    'a delegate to a seat that heads a chain at a higher level',
    { from: 3, to: 4, kind: 'delegate' },
    'Not below',
    twoTrees,
  ],
  ['a delegate to a seat on its own, from any level', { from: 3, to: 4, kind: 'delegate' }, 'ok'],
  [
    'a delegate straight back up to its delegator',
    { from: 2, to: 1, kind: 'delegate' },
    'Points up',
  ],
  ['a delegate straight down', { from: 4, to: 5, kind: 'delegate' }, 'ok'],
  [
    'a consult line up the chain, which any direction allows',
    { from: 3, to: 1, kind: 'consult' },
    'ok',
  ],
  [
    'a second line from the owner to one seat',
    { from: OWNER, to: 4, kind: 'delegate' },
    'Already there',
  ],
  [
    'a line from the owner to a seat that has a delegator',
    { from: OWNER, to: 2, kind: 'delegate' },
    'ok',
    delegated,
  ],
  ['a delegate line dropped on the owner', { from: 2, to: OWNER, kind: 'delegate' }, 'Points up'],
  ['a consult line from the owner', { from: OWNER, to: 2, kind: 'consult' }, 'Not an agent'],
  ['a consult line to the owner', { from: 2, to: OWNER, kind: 'consult' }, 'Not an agent'],
];

// Bug: a delegate loop, a line back up its own chain or a line onto a seat at the leader's level or
// above is accepted by the editor and the server then refuses it after the drop; a second leader, or a
// target beside or above its leader, is refused though the server takes it; or a line from the owner
// is refused as a second leader, or accepted where it ends on the owner or is a consult. Tier: High
// (state logic).
test.each(rows)('checkLine: %s', (_name, candidate, expected, drawing = chart) => {
  const verdict = checkLine(drawing, candidate);
  if (expected === 'ok') {
    expect(verdict.ok).toBe(true);
  } else {
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? '' : verdict.title).toBe(expected);
  }
});

// seat 1 delegates to seat 2 below it, with a seat on each side of it at its own height: a seat
// dropped just under seat 1 leaves the line no clean route, since the lane under seat 1 is walled
// in on both sides and the one below that runs into the dropped seat
const walled: Drawing = {
  seats: [seat(1, 0, 200), seat(2, 0, 500), seat(3, -160, 210), seat(4, 160, 210), seat(5, 800, 0)],
  lines: [{ id: 10, fromSeatId: 1, toSeatId: 2, kind: 'delegate' }],
  ownerLines: [],
};

type DropRow = [string, Drawing, Array<[number, number, number]>, string | null];

const dropRows: Array<DropRow> = [
  ['a drop onto another seat', chart, [[4, 0, 200]], 'would overlap'],
  ['a drop onto the path of a line, which then goes round', chart, [[4, 0, 304]], null],
  ['a drop into empty space', chart, [[4, 600, 200]], null],
  [
    'a column moved together',
    chart,
    [
      [1, 0, 400],
      [2, 0, 600],
      [3, 0, 800],
    ],
    null,
  ],
  [
    'a drop that leaves a line with no clean route, which is drawn across other lines',
    walled,
    [[5, 0, 272]],
    null,
  ],
  ['a drop that overlaps a seat of a walled-in line', walled, [[5, 160, 210]], 'would overlap'],
];

// Bug: a seat dropped onto another is saved and the two overlap for good; and the reverse, a drop
// that only makes a line go round the chart or across other lines is put back though routing is
// never a reason to refuse where a seat is dragged. Tier: High (state logic).
// A group is judged as one move, so two seats of a column moved together never refuse each other.
test.each(dropRows)('dropRefusal: %s', (_name, drawing, moves, expected) => {
  const at = new Map(moves.map(([id, x, y]) => [id, { x, y }]));
  const refusal = dropRefusal(drawing, at);
  if (expected === null) {
    expect(refusal).toBeNull();
  } else {
    expect(refusal).toContain(expected);
  }
});

// Bug: the drag says a line onto a seat with a leader replaces the old one, though nothing is
// replaced any more, and a delegate refused for its level leaves no way on, where a consult line
// (any level, any direction) would do. Tier: Medium (feature).
test('a delegate onto a seat with a leader promises nothing is lost, and a level refusal offers a consult', () => {
  const second = checkLine(chart, { from: 4, to: 2, kind: 'delegate' });
  expect(second.ok ? second.message : '').toBe('Release to delegate to Seat 2.');
  const level = checkLine(twoTrees, { from: 3, to: 4, kind: 'delegate' });
  expect(level.ok ? false : level.offerConsult).toBe(true);
});

type TouchRow = [string, { x: number; y: number; w: number; h: number }, Array<number>, boolean];

const touchRows: Array<TouchRow> = [
  ['a rectangle over part of one seat', { x: 130, y: 240, w: 40, h: 40 }, [1], false],
  ['a rectangle across a column', { x: -20, y: 180, w: 40, h: 500 }, [1, 2, 3], false],
  ['a rectangle that only meets an edge', { x: 144, y: 200, w: 40, h: 40 }, [], false],
  ['a rectangle in empty space', { x: 200, y: 400, w: 100, h: 100 }, [], false],
  ['a rectangle over the owner', { x: ownerBox(chart.seats).x, y: 60, w: 10, h: 10 }, [], true],
];

// Bug: a rectangle selects a seat it only grazes the edge of, misses one it covers only partly, or
// never picks up the owner, so the group dragged is not the one drawn. Tier: High (geometry logic).
test.each(touchRows)('touchedBy: %s', (_name, rect, seats, owner) => {
  expect(touchedBy(chart, rect)).toEqual({ seats, owner });
});

type MoveRow = [string, { dx: number; dy: number; k: number }, Array<[number, number, number]>];

const offGrid: Drawing = { ...chart, seats: [seat(1, 3, 205), seat(2, 100, 400)] };

const moveRows: Array<MoveRow> = [
  [
    'a drag snaps the offset, not each seat, so a seat off the grid keeps its place in the group',
    { dx: 10, dy: 13, k: 1 },
    [
      [1, 11, 221],
      [2, 108, 416],
    ],
  ],
  [
    'a drag at half zoom moves twice as far in the world',
    { dx: 40, dy: 40, k: 0.5 },
    [
      [1, 83, 285],
      [2, 180, 480],
    ],
  ],
  [
    'a drag under half a grid step moves nothing',
    { dx: 3, dy: 3, k: 1 },
    [
      [1, 3, 205],
      [2, 100, 400],
    ],
  ],
];

// Bug: dragging a group snaps each seat to the grid on its own, so the group changes shape, or the
// zoom is ignored and the group lags the pointer. Tier: High (geometry logic).
test.each(moveRows)('movedGroup: %s', (_name, drag, expected) => {
  const moved = movedGroup(offGrid, [1, 2], drag);
  expect([...moved].map(([id, at]) => [id, at.x, at.y])).toEqual(expected);
});

// Bug: an overlap is accepted because another pair already overlapped, or a pair that overlapped and
// still does refuses every later edit. Tier: High (state logic).
test('faultsAdded refuses a pair newly overlapping, and not one that already was', () => {
  const overlap = (a: string, b: string): string =>
    `${a} and ${b} would overlap. Seats need a little room between them.`;
  const scene = (errors: Array<string>): DrawingScene => ({
    scene: { boxes: {}, lines: [], errors: [] },
    errors,
    bad: new Set(),
  });
  const had = overlap('A', 'B');
  const added = overlap('C', 'D');
  expect(faultsAdded(scene([had]), scene([had, added]))).toEqual([added]);
  expect(faultsAdded(scene([had]), scene([had]))).toEqual([]);
  expect(faultsAdded(scene([]), scene([added]))).toEqual([added]);
});

// the walled chart after seat 5 was dropped under seat 1: the line from seat 1 to seat 2 has no clean
// route, and seat 6 stands alone and free to take a line. Seats 7 and 8 close the two 16px channels
// beside seat 5 below it, which the router's gap routes would otherwise slip down.
const crowded: Drawing = {
  ...walled,
  seats: [
    ...walled.seats.filter((row) => row.id !== 5),
    seat(5, 0, 272),
    seat(6, 800, 500),
    seat(7, -72, 344),
    seat(8, 88, 344),
  ],
};

// Bug: a line the shared checker (and so the server) accepts is refused in the editor, or shown
// red, because the drawer found no clean route on a crowded chart. Tier: High (state logic).
test('a valid line on a crowded chart is accepted and still drawn, whatever the router finds', () => {
  const existing = sceneOf(crowded).scene.lines.find((line) => line.id === lineKey(10));
  expect(existing?.err).toBeDefined();
  expect(checkLine(crowded, { from: 1, to: 6, kind: 'delegate' }).ok).toBe(true);
  expect(checkLine(crowded, { from: 1, to: 6, kind: 'consult' }).ok).toBe(true);
  expect(checkLine(crowded, { from: OWNER, to: 6, kind: 'delegate' }).ok).toBe(true);
  const withLine: Drawing = {
    ...crowded,
    lines: [...crowded.lines, { id: 99, fromSeatId: 1, toSeatId: 6, kind: 'delegate' }],
  };
  const drawn = sceneOf(withLine).scene.lines.find((line) => line.id === lineKey(99));
  expect(drawn?.pts.length).toBeGreaterThanOrEqual(2);
  // the shared rules still decide: a duplicate of it is refused
  expect(checkLine(withLine, { from: 1, to: 6, kind: 'delegate' }).ok).toBe(false);
});

// Bug: changing a line's kind or ends is refused for routing, where the shared checker would allow
// it, or allowed where it refuses (a duplicate). Tier: High (state logic).
test('lineChangeRefusal follows the shared rules, never the routing', () => {
  expect(lineChangeRefusal(chart, 10, { kind: 'consult' })).toBeNull();
  expect(lineChangeRefusal(crowded, 10, { toSeatId: 6 })).toBeNull();
  expect(lineChangeRefusal(chart, 11, { fromSeatId: 1, toSeatId: 2 })).toContain('already has');
});

// Bug: seats made through the API have no position and stack at the origin, unreadable and
// undraggable. Tier: High (layout logic the editor's first draw depends on).
test('placeSeats lays unplaced seats out under their leader without overlap, a seat with two leaders under the lowest id', () => {
  const placed = placeSeats(
    [
      { id: 1, x: null, y: null },
      { id: 2, x: null, y: null },
      { id: 3, x: null, y: null },
    ],
    [{ id: 1, fromSeatId: 1, toSeatId: 2, kind: 'delegate' }],
  );
  const [one, two, three] = [placed.get(1), placed.get(2), placed.get(3)];
  expect(two?.y).toBeGreaterThan((one?.y ?? 0) + 56 + 48);
  const spots = new Set([one, two, three].map((spot) => `${spot?.x},${spot?.y}`));
  expect(spots.size).toBe(3);

  // seat 3 has two leaders, both placed, and the line from the higher id comes first
  const shared = placeSeats(
    [
      { id: 1, x: 40, y: 56 },
      { id: 2, x: 720, y: 56 },
      { id: 3, x: null, y: null },
    ],
    [
      { id: 21, fromSeatId: 2, toSeatId: 3, kind: 'delegate' },
      { id: 20, fromSeatId: 1, toSeatId: 3, kind: 'delegate' },
    ],
  );
  expect(shared.get(3)?.x).toBe(40);
});

// Bug: the header's "N levels deep" counts an unattached seat as zero levels, counts the owner as a
// level, follows only one of a seat's several leaders (the short line, when it comes first), or never
// finishes on a loop already in the data. Tier: Medium (feature).
test('chartDepth counts the longest delegate chain in seats, an unattached seat as one level', () => {
  const ids = chart.seats.map((row) => row.id);
  expect(chartDepth(ids, chart.lines)).toBe(3);
  expect(chartDepth([4, 5], [])).toBe(1);
  expect(chartDepth([], [])).toBe(0);
  // seat 3 also has seat 4 above it, listed first; the chain through seats 1 and 2 is still the longest
  const shortFirst = [
    { id: 13, fromSeatId: 4, toSeatId: 3, kind: 'delegate' as const },
    ...chart.lines,
  ];
  expect(chartDepth(ids, shortFirst)).toBe(3);
  // and a seat below that one is the fourth level
  const deeper = [...shortFirst, { id: 14, fromSeatId: 3, toSeatId: 5, kind: 'delegate' as const }];
  expect(chartDepth(ids, deeper)).toBe(4);
  const loop = [
    { id: 1, fromSeatId: 1, toSeatId: 2, kind: 'delegate' as const },
    { id: 2, fromSeatId: 2, toSeatId: 1, kind: 'delegate' as const },
  ];
  expect(chartDepth([1, 2], loop)).toBeGreaterThan(0);
});

// seats 1 and 2 both lead seat 3
const twoLeaders: Drawing = {
  seats: [seat(1, 0, 200), seat(2, 400, 200), seat(3, 200, 400)],
  lines: [
    { id: 10, fromSeatId: 1, toSeatId: 3, kind: 'delegate' },
    { id: 11, fromSeatId: 2, toSeatId: 3, kind: 'delegate' },
  ],
  ownerLines: [],
};

type RemoveRow = [string, Array<number>, Array<number>, Drawing?];

const removeRows: Array<RemoveRow> = [
  ['one of two leaders, which leaves the seat attached to the other', [1], [], twoLeaders],
  ['both leaders, which leaves the seat on its own', [1, 2], [3], twoLeaders],
  ['the top of a chain, whose delegate keeps its own delegate', [1], []],
  ['the middle of a chain, leaving both ends', [2], [1, 3]],
  ['a seat with only a line from the owner', [4], []],
  ['two seats of a chain, leaving the third alone', [1, 2], [3]],
  ['a whole chain, leaving nobody behind', [1, 2, 3], []],
];

// Bug: the Remove seat toast and dialog count every delegate of the removed seats as unattached,
// though one with lines of its own stays attached, or count a seat that is itself being removed.
// Tier: Medium (feature). And a seat counted unattached when it lost one of two leaders.
test.each(removeRows)('unattachedByRemoving: %s', (_name, removed, loose, drawing = chart) => {
  expect([...unattachedByRemoving(drawing, removed)].sort()).toEqual(loose);
});

// Bug: a seat with a line from the owner is counted unattached (badge, header and toast) because
// only delegate lines were read, or goes unattached when its delegator is removed. Tier: Medium
// (feature).
test('a line from the owner attaches a seat, including when its delegator is removed', () => {
  expect([...unattachedIds([4, 5], [], chart.ownerLines)]).toEqual([5]);
  const owned = { ...chart, ownerLines: [...chart.ownerLines, { id: 91, seatId: 3 }] };
  expect([...unattachedByRemoving(owned, [2])]).toEqual([1]);
});
