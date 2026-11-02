import { expect, test } from 'bun:test';

import { maxMountedRows, overscanRows, windowRange } from './window';

const uniform = (count: number, size = 10): Array<number> =>
  Array.from({ length: count }, () => size);

// Bug: the window picks the wrong rows at the edges of the chat (empty chat, the very top or bottom,
// scrolled past the end, one row taller than the view) or mounts more than the cap when the view is huge.
// Tier: High (pure math the whole windowing rests on).
test.each([
  { name: 'an empty chat', sizes: [], top: 0, viewport: 100, expected: { start: 0, end: 0 } },
  {
    name: 'the top: the view plus overscan below, nothing above',
    sizes: uniform(1_000),
    top: 0,
    viewport: 100,
    expected: { start: 0, end: 10 + overscanRows },
  },
  {
    name: 'the middle: overscan both sides',
    sizes: uniform(1_000),
    top: 5_000,
    viewport: 100,
    expected: { start: 500 - overscanRows, end: 510 + overscanRows },
  },
  {
    name: 'the bottom: overscan above, nothing past the last row',
    sizes: uniform(1_000),
    top: 9_900,
    viewport: 100,
    expected: { start: 990 - overscanRows, end: 1_000 },
  },
  {
    name: 'scrolled past the end: the last row stands for the view',
    sizes: uniform(1_000),
    top: 50_000,
    viewport: 100,
    expected: { start: 999 - overscanRows, end: 1_000 },
  },
  {
    name: 'a view holding more rows than the cap: the cap, from the top edge',
    sizes: uniform(1_000),
    top: 1_000,
    viewport: 5_000,
    expected: { start: 100, end: 100 + maxMountedRows },
  },
  {
    name: 'one row taller than the view: that row and its neighbours',
    sizes: [10, 5_000, 10],
    top: 100,
    viewport: 100,
    expected: { start: 0, end: 3 },
  },
  {
    name: 'a view of no height still keeps the row at its edge',
    sizes: uniform(100),
    top: 50,
    viewport: 0,
    expected: { start: 0, end: 5 + 1 + overscanRows },
  },
  {
    name: 'rows of different heights: the edge falls where the heights say',
    sizes: [100, 100, 10, 10, 10, 100],
    top: 205,
    viewport: 20,
    expected: { start: 0, end: 6 },
  },
])('windowRange: $name', ({ sizes, top, viewport, expected }) => {
  const range = windowRange(sizes, top, viewport);
  expect(range).toEqual(expected);
  expect(range.end - range.start).toBeLessThanOrEqual(maxMountedRows);
});

// Bug: the window is recomputed to the exact rows on every pixel, so rows far from the view are taken out
// and put back (and re-rendered) as estimates become measurements, or a jump keeps the old window as well.
// Tier: High (same pure math, the keep rule at its edges).
test.each([
  {
    name: 'a window with a margin either side is kept as it is',
    top: 5_000,
    held: { start: 488, end: 522 },
    expected: { start: 488, end: 522 },
  },
  {
    name: 'a small move inside the margin keeps it',
    top: 5_030,
    held: { start: 488, end: 522 },
    expected: { start: 488, end: 522 },
  },
  {
    name: 'a move that eats the margin below loads a fresh overscan there and keeps the other side',
    top: 5_080,
    held: { start: 488, end: 522 },
    expected: { start: 488, end: 530 },
  },
  {
    name: 'a jump drops the old window',
    top: 9_000,
    held: { start: 488, end: 522 },
    expected: { start: 888, end: 922 },
  },
  {
    name: 'a window at the top of the chat needs no margin above',
    top: 0,
    held: { start: 0, end: 22 },
    expected: { start: 0, end: 22 },
  },
])('windowRange with a held window: $name', ({ top, held, expected }) => {
  expect(windowRange(uniform(1_000), top, 100, held)).toEqual(expected);
});
