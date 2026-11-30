/*
 * Line routing for a canvas of boxes, ported from the approved mockup (docs/mockups/org-chart.html,
 * "router"). Every line is orthogonal, gets its own lane and its own port, and never enters a box
 * or shares a segment with another line, so a leader with five reports draws five separate lines
 * and never one trunk. A line with no such route is still drawn: it comes back with `err` (a reason
 * in words) and a fallback path that keeps out of every box where it can but may cross or run along
 * other lines. `err` only says the route is not a clean one; it never makes a line illegal, so no
 * caller may refuse an edit on it.
 *
 * Pure: boxes in, paths out. The design view uses it for seats; the running view reuses it for its
 * session nodes. What a route may not touch, and how that is checked
 * quickly, is in collisions.ts.
 */

import type { BoxIndex, Placed, Segment, Taken } from './collisions';
import { boxIndex, hitsAnyBox, near, noneTaken, overlapsTaken, takeSegment } from './collisions';

export { segmentHitsBox, segmentsOverlap } from './collisions';

export type Point = readonly [number, number];

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A line to route: its id, and the ids of the boxes it runs from and to. */
export interface LineSpec {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

export interface RoutedLine {
  readonly id: string;
  readonly kind: 'delegate' | 'consult';
  readonly from: string;
  readonly to: string;
  readonly pts: ReadonlyArray<Point>;
  /** Why the line has no clean route; `pts` is then a fallback that may cross other lines. */
  readonly err?: string;
}

export interface Scene {
  readonly boxes: Readonly<Record<string, Box>>;
  readonly lines: ReadonlyArray<RoutedLine>;
  readonly errors: ReadonlyArray<string>;
}

/**
 * A delegate at least this far below its delegator gets the plain drop; one beside, overlapping in
 * height or above it is routed round the outside of the chart.
 */
export const GAP_MIN = 48;
// first lane below a box, then the spacing between lanes
const LANE0 = 9;
const LANE_STEP = 8;
// how many lanes under the delegator and above the target a route is tried on: a fallback that may
// cross lines goes further, to get past seats that wall the nearest lanes in
const LANES = 6;
const FALLBACK_LANES = 14;

/** The path with consecutive duplicate points dropped. */
export const cleanPath = (pts: ReadonlyArray<Point>): Array<Point> => {
  const [first, ...rest] = pts;
  if (first === undefined) {
    return [];
  }
  const out: Array<Point> = [first];
  for (const point of rest) {
    const last = out.at(-1) ?? first;
    if (Math.abs(last[0] - point[0]) > 0.01 || Math.abs(last[1] - point[1]) > 0.01) {
      out.push(point);
    }
  }
  return out;
};

/** The straight pieces of a path, each from one corner to the next. */
export const segmentsOf = (pts: ReadonlyArray<Point>): Array<Segment> => {
  const clean = cleanPath(pts);
  const out: Array<Segment> = [];
  for (let i = 0; i < clean.length - 1; i += 1) {
    const a = clean[i];
    const b = clean[i + 1];
    if (a !== undefined && b !== undefined) {
      out.push([a, b]);
    }
  }
  return out;
};

/** Where routing puts what it finds. */
interface Sink {
  readonly lines: Array<RoutedLine>;
  readonly errors: Array<string>;
}

interface Context {
  readonly boxes: Readonly<Record<string, Box>>;
  readonly index: BoxIndex;
  readonly edges: { readonly left: number; readonly right: number };
  readonly taken: Taken;
}

const boxOf = (boxes: Readonly<Record<string, Box>>, id: string): Box => {
  const box = boxes[id];
  if (box === undefined) {
    throw new Error(`The router was given a line to ${id}, which has no box`);
  }
  return box;
};

/** Which of a route's faults rule it out: a box is always one, a line alongside it only for a clean route. */
type Strictness = 'clean' | 'crossLines';

const clear = (
  ctx: Context,
  pts: ReadonlyArray<Point>,
  skip: ReadonlySet<string>,
  strictness: Strictness,
): boolean =>
  segmentsOf(pts).every(
    (segment) =>
      !hitsAnyBox(ctx.index, segment, (id) => skip.has(id)) &&
      (strictness === 'crossLines' || !overlapsTaken(ctx.taken, segment)),
  );

/*
 * Whether a path is clear when its own two boxes are exempt only where it meets them: the first
 * segment may leave `from`, the last may enter `to`, and no other segment may cross either, so a
 * lane can never run through the delegator or the target.
 */
const clearAtEnds = (
  ctx: Context,
  pts: ReadonlyArray<Point>,
  ends: { readonly from: string; readonly to: string },
  strictness: Strictness,
): boolean => {
  const { from, to } = ends;
  const segments = segmentsOf(pts);
  const last = segments.length - 1;
  return segments.every(
    (segment, i) =>
      !hitsAnyBox(
        ctx.index,
        segment,
        (id) => (id === from && i === 0) || (id === to && i === last),
      ) &&
      (strictness === 'crossLines' || !overlapsTaken(ctx.taken, segment)),
  );
};

const claim = (ctx: Context, pts: ReadonlyArray<Point>): void => {
  for (const segment of segmentsOf(pts)) {
    takeSegment(ctx.taken, segment);
  }
};

const centreX = (box: Box): number => box.x + box.w / 2;

interface Port {
  readonly spec: LineSpec;
  readonly portX: number;
  readonly targetX: number;
  readonly straight: boolean;
}

/**
 * A delegate's own shapes, before any detour: straight down when its port is over the child, else
 * down, across on the first lane that is free, and down onto the child.
 */
const plainRoutes = function* (port: Port, bottom: number, top: number): Generator<Array<Point>> {
  const { portX, targetX } = port;
  if (port.straight) {
    yield [
      [portX, bottom],
      [portX, top],
    ];
    return;
  }
  for (let y = bottom + LANE0; y <= top - LANE0; y += LANE_STEP) {
    yield [
      [portX, bottom],
      [portX, y],
      [targetX, y],
      [targetX, top],
    ];
  }
};

/**
 * Where each delegate line lands on its child's top edge: the middle when it is the only line into
 * that child, else one port per line spread evenly across the edge, the line from further left
 * taking the port further left so the lines do not cross. A child has more than one line into it
 * when a seat has several leaders, or takes a line from the owner as well as from a leader.
 */
const landingXs = (
  boxes: Readonly<Record<string, Box>>,
  delegates: ReadonlyArray<LineSpec>,
): Map<string, number> => {
  const byChild = new Map<string, Array<LineSpec>>();
  for (const spec of delegates) {
    byChild.set(spec.to, [...(byChild.get(spec.to) ?? []), spec]);
  }
  const landing = new Map<string, number>();
  for (const [childId, list] of byChild) {
    const child = boxOf(boxes, childId);
    const ordered = [...list].sort(
      (a, b) => centreX(boxOf(boxes, a.from)) - centreX(boxOf(boxes, b.from)),
    );
    ordered.forEach((spec, i) => {
      landing.set(spec.id, child.x + (child.w * (i + 1)) / (ordered.length + 1));
    });
  }
  return landing;
};

/*
 * Delegate lines leave their parent's bottom edge, one port per line, spread evenly across the
 * edge. The ports are served straight lines first, then the left ones from the outside in, then the
 * right ones from the outside in, so lanes nest instead of crossing.
 */
const routeDelegates = (
  ctx: Context,
  delegates: ReadonlyArray<LineSpec>,
  nameOf: (id: string) => string,
  sink: Sink,
): void => {
  const { lines, errors } = sink;
  const landing = landingXs(ctx.boxes, delegates);
  const byParent = new Map<string, Array<LineSpec>>();
  for (const spec of delegates) {
    byParent.set(spec.from, [...(byParent.get(spec.from) ?? []), spec]);
  }
  const parents = [...byParent.keys()].sort((a, b) => {
    const pa = boxOf(ctx.boxes, a);
    const pb = boxOf(ctx.boxes, b);
    return pa.y - pb.y || pa.x - pb.x;
  });
  for (const parentId of parents) {
    const parent = boxOf(ctx.boxes, parentId);
    const list = [...(byParent.get(parentId) ?? [])].sort(
      (a, b) => centreX(boxOf(ctx.boxes, a.to)) - centreX(boxOf(ctx.boxes, b.to)),
    );
    const bottom = parent.y + parent.h;
    const ports: Array<Port> = list.map((spec, i) => {
      const portX = parent.x + (parent.w * (i + 1)) / (list.length + 1);
      const targetX = landing.get(spec.id) ?? centreX(boxOf(ctx.boxes, spec.to));
      return { spec, portX, targetX, straight: Math.abs(portX - targetX) < 0.75 };
    });
    const left = ports
      .filter((p) => !p.straight && p.targetX < p.portX)
      .sort((a, b) => a.targetX - b.targetX);
    const right = ports
      .filter((p) => !p.straight && p.targetX > p.portX)
      .sort((a, b) => b.targetX - a.targetX);
    for (const port of [...ports.filter((p) => p.straight), ...left, ...right]) {
      const child = boxOf(ctx.boxes, port.spec.to);
      const skip = new Set([parentId, port.spec.to]);
      const base = {
        id: port.spec.id,
        kind: 'delegate' as const,
        from: parentId,
        to: port.spec.to,
      };
      const { portX, targetX } = port;
      const err = `The delegate line from ${nameOf(parentId)} to ${nameOf(port.spec.to)} has no clear path: another seat or line is in the way.`;
      const ends = { from: parentId, to: port.spec.to, portX, targetX };
      // Every shape below starts by dropping from the port at least LANE0. When a line already
      // claimed runs alongside that drop, as it does when a session dispatched more lines than its
      // edge has room for ports SEP apart, none of them can be clear, so none is tried: trying the
      // several hundred of them for each such line is what made a large chart take seconds.
      const portBlocked = overlapsTaken(ctx.taken, [
        [portX, bottom],
        [portX, bottom + LANE0],
      ]);
      if (child.y - bottom < GAP_MIN) {
        // beside, overlapping in height, or above: round the outside of the chart is its own shape
        const pts = portBlocked ? null : outerDetour(ctx, ends, 'clean');
        if (pts !== null) {
          claim(ctx, pts);
          lines.push({ ...base, pts });
          continue;
        }
        const fallback = outerDetour(ctx, ends, 'crossLines') ?? placeholderOuterPath(ctx, ends);
        lines.push({ ...base, pts: fallback, err });
        errors.push(err);
        continue;
      }
      // below with room: the plain drop, else round the chart by a lane along its edge, else the
      // outer route (which can also climb back up to the target)
      const routesFor = (strictness: Strictness): Array<Point> | null =>
        firstClear(ctx, plainRoutes(port, bottom, child.y), skip, strictness) ??
        firstClear(
          ctx,
          detourRoutes(ctx, { portX, bottom, targetX, top: child.y }),
          skip,
          strictness,
        ) ??
        outerDetour(ctx, ends, strictness);
      const pts = portBlocked ? null : routesFor('clean');
      if (pts !== null) {
        claim(ctx, pts);
        lines.push({ ...base, pts });
        continue;
      }
      // no clean route: draw it anyway, across other lines if it must. It claims nothing, so it never
      // takes a lane from a line that has a clean route. Only when every route runs into a seat does
      // it go straight down through one.
      const fallback = routesFor('crossLines') ?? plainDrop(port, bottom, child.y);
      lines.push({ ...base, pts: fallback, err });
      errors.push(err);
    }
  }
};

/** The route of last resort: the line's own shape with no check at all, so it can never be missing. */
const plainDrop = (port: Port, bottom: number, top: number): Array<Point> =>
  port.straight
    ? [
        [port.portX, bottom],
        [port.portX, top],
      ]
    : [
        [port.portX, bottom],
        [port.portX, bottom + LANE0],
        [port.targetX, bottom + LANE0],
        [port.targetX, top],
      ];

/** A delegate line's two ends: the boxes, the port it leaves from and where it lands. */
interface Ends {
  readonly from: string;
  readonly to: string;
  readonly portX: number;
  readonly targetX: number;
}

/** The outer edges of every box: the first lane beyond the chart runs 16px past them. */
const chartEdges = (
  all: ReadonlyArray<Placed>,
): { readonly left: number; readonly right: number } => ({
  left: Math.min(...all.map(({ box }) => box.x)),
  right: Math.max(...all.map(({ box }) => box.x + box.w)),
});

/** Where the lane beyond the chart's edge runs, `o` steps out from the first one. */
const laneX = (edges: { left: number; right: number }, side: Side, o: number): number =>
  side === 'l' ? edges.left - 16 - LANE_STEP * o : edges.right + 16 + LANE_STEP * o;

/** One outer detour's lanes: `y1` under the delegator, `x` beyond the chart, `y2` above the target. */
interface Lanes {
  readonly x: number;
  readonly y1: number;
  readonly y2: number;
}

/*
 * Down from the delegator's bottom to its lane under it, out to the lane beyond the outer edge of
 * every box, along it (up or down) to the lane above the target, across, and down onto the target's
 * top edge, so the arrowhead always points down.
 */
const outerPath = (ends: Ends, from: Box, to: Box, { x, y1, y2 }: Lanes): Array<Point> =>
  cleanPath([
    [ends.portX, from.y + from.h],
    [ends.portX, y1],
    [x, y1],
    [x, y2],
    [ends.targetX, y2],
    [ends.targetX, to.y],
  ]);

const pathLength = (pts: ReadonlyArray<Point>): number =>
  segmentsOf(pts).reduce((sum, [a, b]) => sum + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 0);

/** The outer path on the first lanes of the left side: the last resort for a line with no route at all. */
const placeholderOuterPath = (ctx: Context, ends: Ends): Array<Point> => {
  const from = boxOf(ctx.boxes, ends.from);
  const to = boxOf(ctx.boxes, ends.to);
  return outerPath(ends, from, to, {
    x: laneX(ctx.edges, 'l', 0),
    y1: from.y + from.h + LANE0,
    y2: to.y - LANE0,
  });
};

/**
 * The shortest outer detour on either side that is clear by `strictness`, or null when every lane
 * tried is blocked. A lane
 * under the delegator level with the lane above the target is skipped: the line would run out to
 * the edge and back along itself.
 */
const outerDetour = (ctx: Context, ends: Ends, strictness: Strictness): Array<Point> | null => {
  const lanes = strictness === 'clean' ? LANES : FALLBACK_LANES;
  const under = boxOf(ctx.boxes, ends.from);
  const target = boxOf(ctx.boxes, ends.to);
  const { edges } = ctx;
  let best: Array<Point> | null = null;
  let bestLength = Infinity;
  for (const side of ['l', 'r'] as const) {
    for (let a = 0; a < lanes; a += 1) {
      const y1 = under.y + under.h + LANE0 + LANE_STEP * a;
      for (let b = 0; b < lanes; b += 1) {
        const y2 = target.y - LANE0 - LANE_STEP * b;
        if (Math.abs(y2 - y1) < 5) {
          continue;
        }
        // each step out lengthens the path, so the first clear one is this lane pair's best, and a
        // step that is already no shorter than the best so far ends the pair
        for (let o = 0; o < 6; o += 1) {
          const pts = outerPath(ends, under, target, { x: laneX(edges, side, o), y1, y2 });
          const length = pathLength(pts);
          if (length >= bestLength) {
            break;
          }
          if (clearAtEnds(ctx, pts, ends, strictness)) {
            best = pts;
            bestLength = length;
            break;
          }
        }
      }
    }
  }
  return best;
};

type Side = 'l' | 'r';

/*
 * A way round when neither the straight line nor the one-lane dogleg is clear: down to a lane under
 * the parent, out to a lane along the left or right edge of every box, down it, back in along a lane
 * above the child, and down onto the child. The narrowest detour is tried first.
 */
const detourRoutes = function* (
  ctx: Context,
  span: { portX: number; bottom: number; targetX: number; top: number },
): Generator<Array<Point>> {
  const { portX, bottom, targetX, top } = span;
  const { left, right } = ctx.edges;
  const edges: Array<number> = [];
  for (let j = 0; j < 6; j += 1) {
    edges.push(left - 16 - LANE_STEP * j, right + 16 + LANE_STEP * j);
  }
  const middle = (portX + targetX) / 2;
  edges.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
  for (const x of edges) {
    for (let a = 0; a < 4; a += 1) {
      for (let b = 0; b < 4; b += 1) {
        const y1 = bottom + LANE0 + LANE_STEP * a;
        const y2 = top - LANE0 - LANE_STEP * b;
        if (y2 - y1 >= 5) {
          yield [
            [portX, bottom],
            [portX, y1],
            [x, y1],
            [x, y2],
            [targetX, y2],
            [targetX, top],
          ];
        }
      }
    }
  }
};

interface ConsultPlan {
  readonly spec: LineSpec;
  readonly mode: 'Z' | 'C';
  readonly fromSide: Side;
  readonly toSide: Side;
  // how far the line's ends sit off the side's centre, so no two lines share a port
  fromOffset: number;
  toOffset: number;
}

const planConsult = (spec: LineSpec, source: Box, target: Box): ConsultPlan => {
  const sourceRight = source.x + source.w;
  const targetRight = target.x + target.w;
  if (sourceRight + 24 <= target.x) {
    return { spec, mode: 'Z', fromSide: 'r', toSide: 'l', fromOffset: 0, toOffset: 0 };
  }
  if (targetRight + 24 <= source.x) {
    return { spec, mode: 'Z', fromSide: 'l', toSide: 'r', fromOffset: 0, toOffset: 0 };
  }
  const side: Side = centreX(target) >= centreX(source) ? 'r' : 'l';
  return { spec, mode: 'C', fromSide: side, toSide: side, fromOffset: 0, toOffset: 0 };
};

/* Spreads the ports on one side of one box, ordered by where the other end is, 8px apart. */
const spreadSidePorts = (
  plans: ReadonlyArray<ConsultPlan>,
  boxes: Readonly<Record<string, Box>>,
): void => {
  const slots = new Map<
    string,
    Array<{ plan: ConsultPlan; end: 'fromOffset' | 'toOffset'; otherY: number }>
  >();
  const add = (
    key: string,
    entry: { plan: ConsultPlan; end: 'fromOffset' | 'toOffset'; otherY: number },
  ): void => {
    slots.set(key, [...(slots.get(key) ?? []), entry]);
  };
  for (const plan of plans) {
    const source = boxOf(boxes, plan.spec.from);
    const target = boxOf(boxes, plan.spec.to);
    add(`${plan.spec.from}|${plan.fromSide}`, {
      plan,
      end: 'fromOffset',
      otherY: target.y + target.h / 2,
    });
    add(`${plan.spec.to}|${plan.toSide}`, {
      plan,
      end: 'toOffset',
      otherY: source.y + source.h / 2,
    });
  }
  for (const list of slots.values()) {
    list.sort((a, b) => a.otherY - b.otherY);
    list.forEach((entry, i) => {
      entry.plan[entry.end] = (i - (list.length - 1) / 2) * 8;
    });
  }
};

/* The first of a few candidate routes that is clear by `strictness`, or null. */
const firstClear = (
  ctx: Context,
  candidates: Iterable<Array<Point>>,
  skip: ReadonlySet<string>,
  strictness: Strictness,
): Array<Point> | null => {
  for (const candidate of candidates) {
    if (clear(ctx, candidate, skip, strictness)) {
      return candidate;
    }
  }
  return null;
};

const zRoutes = function* (
  xa: number,
  xb: number,
  y1: number,
  y2: number,
): Generator<Array<Point>> {
  if (near(y1, y2, 0.5)) {
    yield [
      [xa, y1],
      [xb, y1],
    ];
    return;
  }
  const lo = Math.min(xa, xb) + 12;
  const hi = Math.max(xa, xb) - 12;
  const mid = (xa + xb) / 2;
  const columns: Array<number> = [];
  for (let x = Math.ceil(lo / 8) * 8; x <= hi; x += 8) {
    columns.push(x);
  }
  columns.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  for (const x of columns) {
    yield [
      [xa, y1],
      [x, y1],
      [x, y2],
      [xb, y2],
    ];
  }
};

/** A route that loops out past both seats on `side`, in lanes 16px and further beyond them. */
const cRoutes = function* (
  ends: { xa: number; xb: number; y1: number; y2: number },
  side: Side,
): Generator<Array<Point>> {
  const { xa, xb, y1, y2 } = ends;
  const dir = side === 'r' ? 1 : -1;
  const base = dir > 0 ? Math.max(xa, xb) : Math.min(xa, xb);
  for (let j = 0; j < 12; j += 1) {
    const xc = base + dir * (16 + 8 * j);
    yield [
      [xa, y1],
      [xc, y1],
      [xc, y2],
      [xb, y2],
    ];
  }
};

/** A line routed out of the side of its boxes, whatever its kind. */
interface SideLine {
  readonly spec: LineSpec;
  readonly kind: RoutedLine['kind'];
}

/*
 * Side lines leave a side port; a seat's side ports are spread so no two lines share one. A consult
 * is one by nature. A delegate is one when its target is not below it, such as a dispatch from one
 * project's tree into another's.
 */
const routeSideLines = (
  ctx: Context,
  sideLines: ReadonlyArray<SideLine>,
  nameOf: (id: string) => string,
  sink: Sink,
): void => {
  const { lines, errors } = sink;
  const kinds = new Map(sideLines.map(({ spec, kind }) => [spec.id, kind]));
  const plans = sideLines.map(({ spec }) =>
    planConsult(spec, boxOf(ctx.boxes, spec.from), boxOf(ctx.boxes, spec.to)),
  );
  spreadSidePorts(plans, ctx.boxes);
  for (const plan of plans) {
    const source = boxOf(ctx.boxes, plan.spec.from);
    const target = boxOf(ctx.boxes, plan.spec.to);
    const skip = new Set([plan.spec.from, plan.spec.to]);
    const xa = plan.fromSide === 'r' ? source.x + source.w : source.x;
    const xb = plan.toSide === 'l' ? target.x : target.x + target.w;
    const y1 = source.y + source.h / 2 + plan.fromOffset;
    const y2 = target.y + target.h / 2 + plan.toOffset;
    const kind = kinds.get(plan.spec.id) ?? 'consult';
    const base = {
      id: plan.spec.id,
      kind,
      from: plan.spec.from,
      to: plan.spec.to,
    };
    // when the planned shape is blocked, loop round the outside of both seats, on either side
    const around = (side: Side): Generator<Array<Point>> =>
      cRoutes(
        {
          xa: side === 'r' ? source.x + source.w : source.x,
          xb: side === 'r' ? target.x + target.w : target.x,
          y1,
          y2,
        },
        side,
      );
    const err = `The ${kind} line from ${nameOf(plan.spec.from)} to ${nameOf(plan.spec.to)} has no clear path: another seat or line is in the way.`;
    const routesFor = (strictness: Strictness): Array<Point> | null =>
      firstClear(
        ctx,
        plan.mode === 'Z' ? zRoutes(xa, xb, y1, y2) : cRoutes({ xa, xb, y1, y2 }, plan.fromSide),
        skip,
        strictness,
      ) ??
      firstClear(ctx, around('r'), skip, strictness) ??
      firstClear(ctx, around('l'), skip, strictness);
    const pts = routesFor('clean');
    if (pts !== null) {
      claim(ctx, pts);
      lines.push({ ...base, pts });
      continue;
    }
    // no clean route: draw it anyway, across other lines if it must; it claims nothing, so it never
    // takes a lane from a line that has a clean route
    const fallback =
      routesFor('crossLines') ??
      (near(y1, y2, 0.5)
        ? [
            [xa, y1],
            [xb, y2],
          ]
        : [
            [xa, y1],
            [xa, y2],
            [xb, y2],
          ]);
    lines.push({ ...base, pts: fallback, err });
    errors.push(err);
  }
};

/** The lines to route, by how they leave their boxes. */
export interface SceneLines {
  /** From the bottom of the parent down onto the top of the child, wherever the child sits. */
  readonly delegates: ReadonlyArray<LineSpec>;
  /** Out of a side of each box, in any direction. */
  readonly consults: ReadonlyArray<LineSpec>;
  /** Delegates drawn out of a side because their target is not below them. */
  readonly across?: ReadonlyArray<LineSpec>;
}

/**
 * Routes every line between `boxes`. Delegates are routed first (they own the lanes under their
 * parent), then the side lines: the consults and the across delegates. `nameOf` words the errors.
 */
export const routeScene = (
  boxes: Readonly<Record<string, Box>>,
  { delegates, consults, across = [] }: SceneLines,
  nameOf: (id: string) => string,
): Scene => {
  const all = Object.entries(boxes).map(([id, box]) => ({ id, box }));
  const ctx: Context = {
    boxes,
    index: boxIndex(all),
    edges: chartEdges(all),
    taken: noneTaken(),
  };
  const sink: Sink = { lines: [], errors: [] };
  routeDelegates(ctx, delegates, nameOf, sink);
  routeSideLines(
    ctx,
    [
      ...consults.map((spec) => ({ spec, kind: 'consult' as const })),
      ...across.map((spec) => ({ spec, kind: 'delegate' as const })),
    ],
    nameOf,
    sink,
  );
  return { boxes, lines: sink.lines, errors: sink.errors };
};
