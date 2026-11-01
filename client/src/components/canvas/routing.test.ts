import { expect, test } from 'bun:test';

import type { Box, LineSpec } from './routing';
import { routeScene, sceneFaults } from './routing';

const box = (x: number, y: number): Box => ({ x, y, w: 144, h: 56 });
const names = (id: string): string => id;

// Bug: a leader's reports share one trunk, so two lines overlap and the chart cannot say which report a
// line belongs to; or a line is routed through the box of an unrelated seat. Tier: High (geometry logic).
test('a leader with five reports gets five lanes of its own, none through a seat', () => {
  const boxes: Record<string, Box> = { lead: box(400, 0), blocker: box(120, 110) };
  const delegates: Array<LineSpec> = [];
  [0, 1, 2, 3, 4].forEach((i) => {
    boxes[`r${i}`] = box(i * 200 + 24, 240);
    delegates.push({ id: `d${i}`, from: 'lead', to: `r${i}` });
  });
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  expect(sceneFaults(scene)).toEqual([]);
  // five separate ports on the leader's bottom edge, one per line
  const ports = new Set(scene.lines.map((line) => line.pts[0]?.[0]));
  expect(ports.size).toBe(5);
});

// Bug: a consult line between two seats is drawn straight through a seat standing between them.
// Tier: High (geometry logic).
test('a consult line around the seat between its ends does not enter it', () => {
  const boxes: Record<string, Box> = { a: box(0, 0), middle: box(240, 0), c: box(480, 100) };
  const scene = routeScene(
    boxes,
    { delegates: [], consults: [{ id: 'k', from: 'a', to: 'c' }] },
    names,
  );
  expect(sceneFaults(scene)).toEqual([]);
  expect(scene.lines[0]?.pts.length).toBeGreaterThan(2);
});

type DelegateRow = [
  name: string,
  boxes: Record<string, Box>,
  detours: number,
  // the whole path, where it must not change; null where only its ends are pinned
  exact: ReadonlyArray<readonly [number, number]> | null,
];

const delegateRows: Array<DelegateRow> = [
  [
    'straight below, the shape it always had',
    { lead: box(400, 0), report: box(400, 240) },
    0,
    [
      [472, 56],
      [472, 240],
    ],
  ],
  ['beside its delegator', { lead: box(0, 0), report: box(240, 0) }, 0, null],
  ['above its delegator', { lead: box(0, 240), report: box(240, 0) }, 0, null],
  [
    'below with a seat on the straight path, which is a detour',
    { lead: box(400, 0), blocker: box(400, 110), report: box(400, 240) },
    1,
    null,
  ],
];

// Bug: a delegate line to a seat beside or above its delegator is refused as "too close" or drawn
// through a seat, its arrowhead points up into the target, or a line straight down changes shape (the
// Running and States views share this router). Tier: High (geometry logic).
test.each(delegateRows)('a delegate line to a seat %s', (_name, boxes, detours, exact) => {
  const scene = routeScene(
    boxes,
    { delegates: [{ id: 'd', from: 'lead', to: 'report' }], consults: [] },
    names,
  );
  expect(sceneFaults(scene)).toEqual([]);
  // a detour is flagged, so an editor can refuse an edit that needs one
  expect(scene.detours).toHaveLength(detours);
  const pts = scene.lines[0]?.pts ?? [];
  const lead = boxes['lead'];
  const report = boxes['report'];
  expect(pts[0]?.[1]).toBe((lead?.y ?? 0) + 56);
  // lands on the target's top edge from above: the arrowhead points down
  const [beforeLast, last] = pts.slice(-2);
  expect(last).toEqual([(report?.x ?? 0) + 72, report?.y ?? 0]);
  expect(beforeLast?.[0]).toBe(last?.[0]);
  expect(beforeLast?.[1]).toBeLessThan(last?.[1] ?? 0);
  if (exact !== null) {
    expect(pts).toEqual(exact);
  }
});

// Bug: a dispatch from one project's tree into another's, whose target sits level with or above its
// dispatcher, is refused as "too close" (delegate lines point down) or drawn through the seat
// between the two trees. Tier: High (geometry logic).
test('an across delegate leaves a side port and goes round the seat between its ends', () => {
  const boxes: Record<string, Box> = { a: box(0, 200), middle: box(240, 120), c: box(480, 0) };
  const scene = routeScene(
    boxes,
    { delegates: [], consults: [], across: [{ id: 'd', from: 'a', to: 'c' }] },
    names,
  );
  expect(sceneFaults(scene)).toEqual([]);
  expect(scene.lines[0]?.kind).toBe('delegate');
});
