import { expect, test } from 'bun:test';

import type { Box, LineSpec } from './routing';
import { routeScene, segmentHitsBox, segmentsOf } from './routing';
import { sceneFaults } from './sceneFaults';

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
  // the whole path, where it must not change; null where only its ends are pinned
  exact: ReadonlyArray<readonly [number, number]> | null,
];

const delegateRows: Array<DelegateRow> = [
  [
    'straight below, the shape it always had',
    { lead: box(400, 0), report: box(400, 240) },
    [
      [472, 56],
      [472, 240],
    ],
  ],
  ['beside its delegator', { lead: box(0, 0), report: box(240, 0) }, null],
  ['above its delegator', { lead: box(0, 240), report: box(240, 0) }, null],
  [
    'below with a seat on the straight path, which goes round it',
    { lead: box(400, 0), blocker: box(400, 110), report: box(400, 240) },
    [
      [472, 56],
      [472, 65],
      [384, 65],
      [384, 231],
      [472, 231],
      [472, 240],
    ],
  ],
];

// Bug: a delegate line to a seat beside or above its delegator is refused as "too close" or drawn
// through a seat, its arrowhead points up into the target, or a line straight down changes shape (the
// Running and States views share this router). Tier: High (geometry logic).
test.each(delegateRows)('a delegate line to a seat %s', (_name, boxes, exact) => {
  const scene = routeScene(
    boxes,
    { delegates: [{ id: 'd', from: 'lead', to: 'report' }], consults: [] },
    names,
  );
  expect(sceneFaults(scene)).toEqual([]);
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

type LeadersRow = [name: string, boxes: Record<string, Box>];

const leadersRows: Array<LeadersRow> = [
  ['two leaders on one row', { lead1: box(0, 0), lead2: box(400, 0), report: box(200, 240) }],
  [
    'two leaders on different rows, the nearer one beside the other',
    { lead1: box(0, 0), lead2: box(240, 120), report: box(200, 360) },
  ],
];

// Bug: a seat with several leaders has its lines land on one point, so they overlap and the chart
// cannot say how many leaders it has, or one of them is routed through the other's seat. Tier: High
// (geometry logic).
test.each(leadersRows)(
  '%s: each line lands on its own port of the seat, none through a seat',
  (_name, boxes) => {
    const scene = routeScene(
      boxes,
      {
        delegates: [
          { id: 'd1', from: 'lead1', to: 'report' },
          { id: 'd2', from: 'lead2', to: 'report' },
        ],
        consults: [],
      },
      names,
    );
    expect(sceneFaults(scene)).toEqual([]);
    const report = boxes['report'];
    const lands = scene.lines.map((line) => line.pts.at(-1));
    expect(new Set(lands.map((point) => point?.[0])).size).toBe(2);
    for (const point of lands) {
      expect(point?.[1]).toBe(report?.y);
      expect(point?.[0]).toBeGreaterThan(report?.x ?? 0);
      expect(point?.[0]).toBeLessThan((report?.x ?? 0) + (report?.w ?? 0));
    }
  },
);

// Bug: a dispatch from one project's tree into another's, whose target sits level with or above its
// dispatcher, is refused as "too close" (the router once drew only a delegate whose target is
// below its delegator) or drawn through the seat between the two trees. Tier: High (geometry logic).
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

// Bug: a session that dispatched more lines than its edge has room for ports SEP apart (the live
// Running view had one with 94) either loses lines that have a clear path, when the router stops
// searching for a port whose drop another line already runs beside, or draws a line through a seat
// or along another line. Tier: High (geometry logic).
test('a leader with more reports than ports keeps every other line and flags the rest', () => {
  const boxes: Record<string, Box> = { lead: { x: 2000, y: 0, w: 208, h: 88 } };
  const delegates: Array<LineSpec> = [];
  for (let i = 0; i < 40; i += 1) {
    boxes[`r${i}`] = { x: i * 248, y: 256, w: 208, h: 88 };
    delegates.push({ id: `d${i}`, from: 'lead', to: `r${i}` });
  }
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  const routed = scene.lines.filter((line) => line.err === undefined);
  // the ports sit 5 px apart, under SEP, so only one in two can drop clear of its neighbour
  expect(routed).toHaveLength(20);
  expect(scene.errors).toHaveLength(20);
  expect(sceneFaults({ ...scene, lines: routed })).toEqual([]);
});

// Bug: a line with no clean route is drawn through a seat, or not drawn at all, so a valid line is
// missing or unreadable on a crowded chart. Tier: High (geometry logic).
test('a line with no clean route is still drawn, on a fallback that keeps out of every seat', () => {
  const boxes: Record<string, Box> = { lead: { x: 2000, y: 0, w: 208, h: 88 } };
  const delegates: Array<LineSpec> = [];
  for (let i = 0; i < 40; i += 1) {
    boxes[`r${i}`] = { x: i * 248, y: 256, w: 208, h: 88 };
    delegates.push({ id: `d${i}`, from: 'lead', to: `r${i}` });
  }
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  expect(scene.lines).toHaveLength(40);
  const flagged = scene.lines.filter((line) => line.err !== undefined);
  expect(flagged.length).toBeGreaterThan(0);
  for (const line of flagged) {
    expect(line.pts.length).toBeGreaterThanOrEqual(2);
    for (const segment of segmentsOf(line.pts)) {
      for (const placed of Object.values(boxes)) {
        expect(segmentHitsBox(segment, placed, -0.6)).toBe(false);
      }
    }
  }
});
