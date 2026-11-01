import { expect, test } from 'bun:test';

import type { Drawing } from './chart';
import type { DrawingScene } from './chart';
import {
  chartDepth,
  checkLine,
  dropRefusal,
  faultsAdded,
  OWNER,
  placeSeats,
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

// a seat that already has a delegator: the line from the owner is not a second one
const delegated: Drawing = {
  seats: [seat(1, 0, 200), seat(2, 400, 400)],
  lines: [{ id: 10, fromSeatId: 1, toSeatId: 2, kind: 'delegate' }],
  ownerLines: [],
};

type Row = [string, Parameters<typeof checkLine>[1], string | 'ok', Drawing?];

const rows: Array<Row> = [
  ['a delegate loop', { from: 3, to: 1, kind: 'delegate' }, 'Makes a loop'],
  ['a second delegator', { from: 4, to: 2, kind: 'delegate' }, 'Already has a delegator'],
  ['a delegate to a seat that is not below', { from: 3, to: 4, kind: 'delegate' }, 'Points up'],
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

// Bug: a delegate loop, a second delegator, or a line pointing up is accepted by the editor and the
// server then refuses it after the drop; or a line from the owner is refused as a second delegator,
// or accepted where it ends on the owner or is a consult. Tier: High (state logic).
test.each(rows)('checkLine: %s', (_name, candidate, expected, drawing = chart) => {
  const verdict = checkLine(drawing, candidate);
  if (expected === 'ok') {
    expect(verdict.ok).toBe(true);
  } else {
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? '' : verdict.title).toBe(expected);
  }
});

// Bug: a seat dropped onto another is saved and the two overlap for good, or a drop onto a line's
// path is saved and the line detours round the whole chart instead of being put back. Tier: High (state logic).
test('dropRefusal puts back a drop onto another seat or a line, and lets a clear one stay', () => {
  expect(dropRefusal(chart, 4, 0, 200)).toContain('would overlap');
  expect(dropRefusal(chart, 4, 0, 304)).toContain('Seat 1 to Seat 2 has no clear path');
  expect(dropRefusal(chart, 4, 600, 200)).toBeNull();
});

// Bug: a line that already detoured is pushed into having no path at all, and the edit is accepted
// because the detour and the error share their wording. Tier: High (state logic).
test('faultsAdded refuses a detour turning into no path, and keeps a detour the chart had', () => {
  const blocked =
    'The delegate line from A to B has no clear path: another seat or line is in the way.';
  const scene = (errors: Array<string>, detours: Array<string>): DrawingScene => ({
    scene: { boxes: {}, lines: [], errors, detours },
    errors,
    bad: new Set(),
  });
  expect(faultsAdded(scene([], [blocked]), scene([blocked], []))).toEqual([blocked]);
  expect(faultsAdded(scene([], [blocked]), scene([], [blocked]))).toEqual([]);
  expect(faultsAdded(scene([], []), scene([], [blocked]))).toEqual([blocked]);
});

// Bug: seats made through the API have no position and stack at the origin, unreadable and
// undraggable. Tier: High (layout logic the editor's first draw depends on).
test('placeSeats lays unplaced seats out under their delegator without overlap', () => {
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
});

// Bug: the header's "N levels deep" counts an unattached seat as zero levels, or counts the owner as
// a level. Tier: Medium (feature).
test('chartDepth counts the longest delegate chain in seats, an unattached seat as one level', () => {
  const ids = chart.seats.map((row) => row.id);
  expect(chartDepth(ids, chart.lines)).toBe(3);
  expect(chartDepth([4, 5], [])).toBe(1);
  expect(chartDepth([], [])).toBe(0);
});

// Bug: the Remove seat toast counts every delegate of the removed seat as unattached, though one with
// lines of its own stays attached. Tier: Medium (feature).
test('unattachedByRemoving names only the seats left with no delegate line', () => {
  expect([...unattachedByRemoving(chart, 1)]).toEqual([]);
  expect([...unattachedByRemoving(chart, 2)].sort()).toEqual([1, 3]);
  expect([...unattachedByRemoving(chart, 4)]).toEqual([]);
});

// Bug: a seat with a line from the owner is counted unattached (badge, header and toast) because
// only delegate lines were read, or goes unattached when its delegator is removed. Tier: Medium
// (feature).
test('a line from the owner attaches a seat, including when its delegator is removed', () => {
  expect([...unattachedIds([4, 5], [], chart.ownerLines)]).toEqual([5]);
  const owned = { ...chart, ownerLines: [...chart.ownerLines, { id: 91, seatId: 3 }] };
  expect([...unattachedByRemoving(owned, 2)]).toEqual([1]);
});
