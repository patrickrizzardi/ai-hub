import { expect, test } from 'bun:test';

import { routeScene } from '@/components/canvas/routing';
import type { Box } from '@/components/canvas/routing';
import { segmentHitsBox, segmentsOf } from '@/components/canvas/routing';
import { sessionEntry } from '@/features/sessions/testServer';

import { layoutTrees, NODE_H, NODE_W } from './layout';
import { buildTrees } from './sessionTrees';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A project lead (session 1) that dispatched `count` agents, one after the next. */
const leadWithAgents = (count: number): ReturnType<typeof layoutTrees> => {
  const sessions = [
    sessionEntry(uuid(1), { projectId: 7, createdAt: '2026-10-30T12:00:00.000Z' }),
    ...Array.from({ length: count }, (_, i) =>
      sessionEntry(uuid(i + 2), {
        projectId: 7,
        parentSessionId: uuid(1),
        createdAt: `2026-10-30T12:01:${String(i).padStart(2, '0')}.000Z`,
        state: i % 3 === 0 ? 'idle' : 'running',
      }),
    ),
  ];
  return layoutTrees(buildTrees(sessions));
};

// Bug: about 90 sessions under one lead stand in a single row thousands of pixels wide, unreadable
// even at 25% zoom with Fit; or a session is dropped to make it fit, or a wrapped session's line has
// no route. Tier: High (the layout is pure geometry the whole view stands on).
test('a lead with 90 agents wraps them into rows of at most 8, keeps every one and draws a line to each', () => {
  const layout = leadWithAgents(90);
  const lead = layout.boxes[uuid(1)];
  const agents = Array.from({ length: 90 }, (_, i) => layout.boxes[uuid(i + 2)]);
  expect(lead).toBeDefined();
  expect(agents.every((box) => box !== undefined)).toBe(true);
  const boxes = agents.filter((box): box is Box => box !== undefined);

  const rows = new Map<number, number>();
  for (const box of boxes) {
    rows.set(box.y, (rows.get(box.y) ?? 0) + 1);
  }
  expect(Math.max(...rows.values())).toBe(8);
  expect(rows.size).toBe(12);
  // every row sits under the lead and the one before it
  const ys = [...rows.keys()].sort((a, b) => a - b);
  expect(ys[0]).toBeGreaterThan((lead?.y ?? 0) + NODE_H);
  ys.slice(1).forEach((y, i) => expect(y).toBeGreaterThan((ys[i] ?? 0) + NODE_H));

  // the tree is about square, not a strip: wider than tall by far less than the 90-in-a-row's 90 to 1
  const width =
    Math.max(...boxes.map((box) => box.x + NODE_W)) - Math.min(...boxes.map((box) => box.x));
  const height = Math.max(...boxes.map((box) => box.y + NODE_H)) - (lead?.y ?? 0);
  expect(width / height).toBeLessThan(2);

  // no two sessions overlap
  const all = Object.values(layout.boxes);
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) {
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart).toBe(true);
    }
  }

  // a line from the lead to every agent, wrapped ones included, and none runs through a session
  expect(layout.delegates).toHaveLength(90);
  const scene = routeScene(layout.boxes, layout, () => 'a session');
  expect(scene.lines).toHaveLength(90);
  for (const line of scene.lines) {
    segmentsOf(line.pts).forEach((segment, index, segments) => {
      for (const [id, box] of Object.entries(layout.boxes)) {
        const ownEnd =
          (id === line.from && index === 0) || (id === line.to && index === segments.length - 1);
        if (!ownEnd) {
          expect(segmentHitsBox(segment, box, -0.6)).toBe(false);
        }
      }
    });
  }
});

test('a lead with 8 agents or fewer keeps them in one row', () => {
  const layout = leadWithAgents(8);
  const ys = new Set(Array.from({ length: 8 }, (_, i) => layout.boxes[uuid(i + 2)]?.y));
  expect(ys.size).toBe(1);
});
