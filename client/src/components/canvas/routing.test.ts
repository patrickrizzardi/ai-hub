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
  const scene = routeScene(boxes, delegates, [], names);
  expect(sceneFaults(scene)).toEqual([]);
  // five separate ports on the leader's bottom edge, one per line
  const ports = new Set(scene.lines.map((line) => line.pts[0]?.[0]));
  expect(ports.size).toBe(5);
});

// Bug: a consult line between two seats is drawn straight through a seat standing between them.
// Tier: High (geometry logic).
test('a consult line around the seat between its ends does not enter it', () => {
  const boxes: Record<string, Box> = { a: box(0, 0), middle: box(240, 0), c: box(480, 100) };
  const scene = routeScene(boxes, [], [{ id: 'k', from: 'a', to: 'c' }], names);
  expect(sceneFaults(scene)).toEqual([]);
  expect(scene.lines[0]?.pts.length).toBeGreaterThan(2);
});

// Bug: a delegate line whose straight path has a seat on it is refused or drawn through the seat, so a
// seat under the owner behind another one has no line. Tier: High (geometry logic).
test('a delegate line with a seat on its straight path goes round the chart', () => {
  const boxes: Record<string, Box> = {
    lead: box(400, 0),
    blocker: box(400, 110),
    report: box(400, 240),
  };
  const scene = routeScene(boxes, [{ id: 'd', from: 'lead', to: 'report' }], [], names);
  expect(sceneFaults(scene)).toEqual([]);
  expect(scene.lines[0]?.pts.length).toBeGreaterThan(4);
  // flagged, so an editor can refuse an edit that needs it
  expect(scene.detours).toHaveLength(1);
});
