import { expect, test } from 'bun:test';

import type { Box, RoutedLine } from '@/components/canvas/routing';
import { segmentHitsBox, segmentsOf, segmentsOverlap } from '@/components/canvas/routing';
import { sessionEntry } from '@/features/sessions/testServer';

import { layoutTrees, NODE_H, NODE_W } from './layout';
import { routeRunning } from './routeRunning';
import { buildTrees } from './sessionTrees';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * A project lead (session 1) that dispatched `count` agents, one after the next, and the agents
 * `grandchildren` maps (an agent's number, from 1) to how many each of those dispatched. Agent n is
 * session n + 1; the grandchildren follow after the last agent.
 */
const leadWithAgents = (
  count: number,
  grandchildren: Readonly<Record<number, number>> = {},
): ReturnType<typeof layoutTrees> => {
  const created = (n: number): string =>
    new Date(Date.parse('2026-10-30T12:01:00.000Z') + n * 1000).toISOString();
  const below = Object.entries(grandchildren).flatMap(([agent, many], group) =>
    Array.from({ length: many }, (_, i) => ({
      agent: Number(agent),
      n: count + 1 + group * 100 + i,
    })),
  );
  const sessions = [
    sessionEntry(uuid(1), { projectId: 7, createdAt: '2026-10-30T12:00:00.000Z' }),
    ...Array.from({ length: count }, (_, i) =>
      sessionEntry(uuid(i + 2), {
        projectId: 7,
        parentSessionId: uuid(1),
        createdAt: created(i),
        state: i % 3 === 0 ? 'idle' : 'running',
      }),
    ),
    ...below.map(({ agent, n }) =>
      sessionEntry(uuid(n + 1), {
        projectId: 7,
        parentSessionId: uuid(agent + 1),
        createdAt: created(n),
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
  expect(layout.delegates.length + layout.routed.length).toBe(90);
  const scene = routeRunning(layout, () => 'a session');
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

const crosses = (
  a: ReturnType<typeof segmentsOf>[number],
  b: ReturnType<typeof segmentsOf>[number],
): boolean => {
  const aHorizontal = a[0][1] === a[1][1];
  if (aHorizontal === (b[0][1] === b[1][1])) {
    return false;
  }
  const [h, v] = aHorizontal ? [a, b] : [b, a];
  const inside = (value: number, p: number, q: number): boolean =>
    value > Math.min(p, q) + 0.01 && value < Math.max(p, q) - 0.01;
  return inside(v[0][0], h[0][0], h[1][0]) && inside(h[0][1], v[0][1], v[1][1]);
};

const linesOf = (layout: ReturnType<typeof layoutTrees>): ReadonlyArray<RoutedLine> =>
  routeRunning(layout, () => 'a session').lines;

// Bug: gutter routing sends two lines down one lane, a line through a card, a line round the
// outside of the block, or a line that does not end on its own card's top, so a line cannot be
// followed to its card. Tier: High (the router is pure geometry; a wrong lane is invisible in a
// unit render). Agents 5 and 20 have grandchildren, agent 20 enough to wrap a block of its own.
test('90 agents with grandchildren: every line ends on its own card, crosses no card, shares no segment, stays inside the block and keeps its gutter order', () => {
  const layout = leadWithAgents(90, { 5: 3, 20: 12 });
  const lines = linesOf(layout);
  const agentIds = Array.from({ length: 90 }, (_, i) => uuid(i + 2));
  const routed = new Map(layout.routed.map((line) => [line.id, line]));
  // the lead's 90 lines and agent 20's 12 are gutter-routed; agent 5's 3 are not
  expect(routed.size).toBe(102);

  // every line ends at its own card's top, coming down onto it
  for (const line of lines) {
    const box = layout.boxes[line.to];
    const parent = layout.boxes[line.from];
    const last = line.pts.at(-1);
    const beforeLast = line.pts.at(-2);
    expect(box).toBeDefined();
    expect(last?.[1]).toBeCloseTo(box?.y ?? NaN, 5);
    expect(last?.[0]).toBeGreaterThan(box?.x ?? Infinity);
    expect(last?.[0]).toBeLessThan((box?.x ?? 0) + NODE_W);
    expect(beforeLast?.[0]).toBe(last?.[0]);
    expect(line.pts[0]?.[1]).toBeCloseTo((parent?.y ?? NaN) + NODE_H, 5);
  }
  expect(new Set(lines.map((line) => line.id)).size).toBe(lines.length);

  // none runs through a card, and none shares a segment with another
  const segments = lines.map((line) => ({ line, segments: segmentsOf(line.pts) }));
  for (const { line, segments: own } of segments) {
    own.forEach((segment, index) => {
      for (const [id, box] of Object.entries(layout.boxes)) {
        const ownEnd =
          (id === line.from && index === 0) || (id === line.to && index === own.length - 1);
        if (!ownEnd) {
          expect(segmentHitsBox(segment, box, -0.6)).toBe(false);
        }
      }
    });
  }
  const shared: Array<string> = [];
  for (const [i, a] of segments.entries()) {
    for (const b of segments.slice(i + 1)) {
      if (a.segments.some((s) => b.segments.some((t) => segmentsOverlap(s, t, 0.5)))) {
        shared.push(`${a.line.id} and ${b.line.id}`);
      }
    }
  }
  expect(shared).toEqual([]);

  // no line goes round the outside of the lead's block: left of its first card by no more than the
  // first gutter, right of its last card by nothing
  const agents = agentIds
    .map((id) => layout.boxes[id])
    .filter((box): box is Box => box !== undefined);
  const cardsLeft = Math.min(...agents.map((box) => box.x));
  const cardsRight = Math.max(...agents.map((box) => box.x + box.w));
  const firstGutter = 11 * 8 + 2 * 12;
  for (const id of agentIds) {
    for (const [x] of routed.get(id)?.pts ?? []) {
      expect(x).toBeGreaterThanOrEqual(cardsLeft - firstGutter);
      expect(x).toBeLessThanOrEqual(cardsRight);
    }
  }

  // in a gutter the row nearest the top has the lane nearest the column, and every lane is in its gutter
  const columns = new Map<number, Array<{ box: Box; id: string }>>();
  agents.forEach((box, i) => {
    columns.set(box.x, [...(columns.get(box.x) ?? []), { box, id: agentIds[i] ?? '' }]);
  });
  for (const column of columns.values()) {
    const lanes = [...column]
      .sort((a, b) => a.box.y - b.box.y)
      .map(({ box, id }) => ({ box, lane: routed.get(id)?.pts[2]?.[0] ?? NaN }));
    lanes.forEach(({ box, lane }, i) => {
      expect(lane).toBeLessThan(box.x);
      if (i > 0) {
        expect(lane).toBeLessThan(lanes[i - 1]?.lane ?? -Infinity);
      }
    });
  }

  // the lines cross as little as the order allows: here, not once
  const crossings = segments.flatMap(({ line, segments: own }, i) =>
    segments
      .slice(i + 1)
      .filter((other) => own.some((s) => other.segments.some((t) => crosses(s, t))))
      .map((other) => `${line.id} x ${other.line.id}`),
  );
  expect(crossings).toEqual([]);
});

// Bug: the band under the parent takes a lane per line (about 90 lanes) instead of letting runs
// that do not overlap in x share a y. Tier: High (a taller band pushes every row down).
test('band lanes are shared by runs that do not overlap in x', () => {
  const layout = leadWithAgents(90);
  const lead = layout.boxes[uuid(1)];
  const bandYs = new Set(
    layout.routed.map((line) => line.pts[1]?.[1]).filter((y): y is number => y !== undefined),
  );
  expect(lead).toBeDefined();
  expect(layout.routed).toHaveLength(90);
  expect(bandYs.size).toBeLessThan(60);
});
