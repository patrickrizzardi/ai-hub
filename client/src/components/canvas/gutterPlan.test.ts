import { expect, test } from 'bun:test';

import type { Box, LineSpec, Point, Scene } from './routing';
import { routeScene, segmentsOf } from './routing';
import { sceneFaults } from './sceneFaults';

const SEAT_W = 144;
const seat = (x: number, y: number): Box => ({ x, y, w: SEAT_W, h: 56 });
const names = (id: string): string => id;

/*
 * Chief's chart: a seat with five reports in a row, another with three, and a seat standing right
 * above each report, so no straight drop or dogleg between the rows is free.
 */
const chiefsChart = (): { boxes: Record<string, Box>; delegates: Array<LineSpec> } => {
  const boxes: Record<string, Box> = { leadA: seat(480, 200), leadB: seat(1240, 200) };
  const delegates: Array<LineSpec> = [];
  const columns: ReadonlyArray<readonly [string, string, number]> = [
    ...[0, 176, 352, 528, 704].map((x, i) => ['leadA', `a${i}`, x] as const),
    ...[976, 1152, 1328].map((x, i) => ['leadB', `b${i}`, x] as const),
  ];
  for (const [lead, name, x] of columns) {
    boxes[name] = seat(x, 480);
    boxes[`above-${name}`] = seat(x, 340);
    delegates.push({ id: `to-${name}`, from: lead, to: name });
  }
  return { boxes, delegates };
};

const lengthOf = (pts: ReadonlyArray<Point>): number =>
  segmentsOf(pts).reduce((sum, [a, b]) => sum + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 0);

/** How much longer a line is than the shortest way from its port to its landing. */
const extraLength = (pts: ReadonlyArray<Point>): number => {
  const [first] = pts;
  const last = pts.at(-1);
  const direct =
    Math.abs((first?.[0] ?? 0) - (last?.[0] ?? 0)) + ((last?.[1] ?? 0) - (first?.[1] ?? 0));
  return lengthOf(pts) - direct;
};

/** The places where a line crosses another at a right angle. */
const crossings = (scene: Scene): Array<string> => {
  const found: Array<string> = [];
  scene.lines.forEach((a, i) => {
    for (const b of scene.lines.slice(i + 1)) {
      for (const [p, q] of segmentsOf(a.pts)) {
        for (const [r, s] of segmentsOf(b.pts)) {
          const aHorizontal = p[1] === q[1];
          if (aHorizontal === (r[1] === s[1])) {
            continue;
          }
          const [h, v] = aHorizontal
            ? ([
                [p, q],
                [r, s],
              ] as const)
            : ([
                [r, s],
                [p, q],
              ] as const);
          const withinX =
            v[0][0] > Math.min(h[0][0], h[1][0]) && v[0][0] < Math.max(h[0][0], h[1][0]);
          const withinY =
            h[0][1] > Math.min(v[0][1], v[1][1]) && h[0][1] < Math.max(v[0][1], v[1][1]);
          if (withinX && withinY) {
            found.push(`${a.id} crosses ${b.id}`);
          }
        }
      }
    }
  });
  return found;
};

// Bug: in Design a seat's lines to several reports loop round the outside of the whole chart and
// back in, so the chart cannot be read, or two of them share a lane or a port, or one runs through a
// seat. Tier: High (geometry logic).
test("on Chief's chart each line takes a gap beside its report, never round the outside", () => {
  const { boxes, delegates } = chiefsChart();
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  expect(sceneFaults(scene)).toEqual([]);
  for (const line of scene.lines) {
    // a loop round the chart adds well over a seat's width to the way; a gap beside the report adds less
    expect(extraLength(line.pts)).toBeLessThan(2 * SEAT_W);
  }
  // each leader's lines leave by ports of their own
  for (const lead of ['leadA', 'leadB']) {
    const ports = scene.lines.filter((line) => line.from === lead).map((line) => line.pts[0]?.[0]);
    expect(new Set(ports).size).toBe(ports.length);
  }
});

// Bug: lines sharing a gap are laid out in the wrong order, so a line that turns in early is crossed
// by one that goes on down the same gap. Tier: High (geometry logic).
test('lines down one gap are ordered so a line turning in early crosses none going further', () => {
  const boxes: Record<string, Box> = {
    lead: seat(352, 0),
    cover1: seat(0, 120),
    early: seat(0, 300),
    cover2: seat(0, 420),
    late: seat(0, 540),
  };
  const delegates: Array<LineSpec> = [
    { id: 'to-early', from: 'lead', to: 'early' },
    { id: 'to-late', from: 'lead', to: 'late' },
  ];
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  expect(sceneFaults(scene)).toEqual([]);
  expect(crossings(scene)).toEqual([]);
  const laneOf = (id: string): number =>
    segmentsOf(scene.lines.find((line) => line.id === id)?.pts ?? [])
      .map(([a, b]) =>
        a[0] === b[0] ? { x: a[0], length: Math.abs(a[1] - b[1]) } : { x: 0, length: 0 },
      )
      .reduce((longest, vertical) => (vertical.length > longest.length ? vertical : longest)).x;
  // both turn left into their seats, and the one turning in higher takes the lane further left
  expect(laneOf('to-early')).toBeLessThan(laneOf('to-late'));
});

// Bug: with the seats only the minimum 16px apart each gap holds one lane, and a line with no lane
// left in its own gap loops round the chart or runs along another line, or the order the lines arrive
// in changes who gets which lane. Tier: High (geometry logic).
test('a row of reports with 16px gaps still gets one clean lane per line', () => {
  const boxes: Record<string, Box> = { lead: seat(344, 0) };
  const delegates: Array<LineSpec> = [];
  for (let i = 0; i < 5; i += 1) {
    boxes[`above${i}`] = seat(i * (SEAT_W + 16), 160);
    boxes[`report${i}`] = seat(i * (SEAT_W + 16), 320);
    delegates.push({ id: `to-report${i}`, from: 'lead', to: `report${i}` });
  }
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  expect(sceneFaults(scene)).toEqual([]);
  for (const line of scene.lines) {
    expect(extraLength(line.pts)).toBeLessThan(2 * SEAT_W);
  }
  const reordered = routeScene(boxes, { delegates: [...delegates].reverse(), consults: [] }, names);
  for (const line of scene.lines) {
    expect(reordered.lines.find((other) => other.id === line.id)?.pts).toEqual(line.pts);
  }
});

// Bug: dragging one seat reshuffles the lanes of lines that have nothing to do with it, so the chart
// jumps under Chief's pointer. Tier: High (geometry logic).
test('a line keeps its route when an unrelated seat moves', () => {
  const { boxes, delegates } = chiefsChart();
  const before = routeScene(boxes, { delegates, consults: [] }, names);
  const moved = routeScene(
    { ...boxes, 'above-b2': seat(2000, 900) },
    { delegates, consults: [] },
    names,
  );
  const routeOf = (scene: Scene, id: string): ReadonlyArray<Point> | undefined =>
    scene.lines.find((line) => line.id === id)?.pts;
  for (const { id } of delegates.filter((spec) => spec.from === 'leadA')) {
    expect(routeOf(moved, id)).toEqual(routeOf(before, id));
  }
});

// Bug: a gap lane taken by one line crowds the lanes under the parent that a later line needed, so a
// scene the dogleg-and-outer routes could route cleanly was left with a line on its fallback, sharing
// a segment. Tier: High (geometry logic).
test('a scene that gap lanes crowd into a fault is routed the way that leaves none', () => {
  const boxes: Record<string, Box> = {
    p0: seat(0, 100),
    s1: seat(968, 200),
    s3: seat(363, 230),
    s4: seat(1144, 230),
    s5: seat(88, 200),
    s6: seat(0, 430),
    s7: seat(1144, 730),
    s8: seat(384, 630),
  };
  const delegates: Array<LineSpec> = ['s1', 's4', 's5', 's7', 's8'].map((to) => ({
    id: `d-${to}`,
    from: 'p0',
    to,
  }));
  const scene = routeScene(boxes, { delegates, consults: [] }, names);
  expect(sceneFaults(scene)).toEqual([]);
  expect(scene.errors).toEqual([]);
});
