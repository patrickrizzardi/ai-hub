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

import { boxIndex, near, noneTaken, overlapsTaken } from './collisions';
import { chartEdges, detourRoutes, outerDetour, placeholderOuterPath } from './outerRoutes';
import type { Context, Side, Strictness } from './routeKit';
import type { GutterLane, GutterLine } from './gutterPlan';
import { firstGutterRoute, LEVELS, planGutters } from './gutterPlan';
import { boxOf, claim, clear, LANE0, LANE_STEP } from './routeKit';

export { segmentHitsBox, segmentsOverlap } from './collisions';
export { cleanPath, segmentsOf } from './routeKit';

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
  readonly kind: 'delegate' | 'consult' | 'observe';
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
/** Where routing puts what it finds. */
interface Sink {
  readonly lines: Array<RoutedLine>;
  readonly errors: Array<string>;
}

const centreX = (box: Box): number => box.x + box.w / 2;

interface Port {
  readonly spec: LineSpec;
  readonly portX: number;
  readonly targetX: number;
  readonly straight: boolean;
}

/**
 * A delegate's own shapes, before any detour: straight down when its port is over the child, else
 * down, across on the first lane that is free, and down onto the child. `depth` picks the lanes:
 * the shallow ones are the first LEVELS under the parent, where the run stays in the band under it;
 * the deep ones are those below, which run between or under the seats that stand in the way. A deep
 * dogleg is the last of the shapes tried before the way round the chart, so a gap lane, which hugs
 * no seat, is tried first.
 */
const plainRoutes = function* (
  port: Port,
  rows: { readonly bottom: number; readonly top: number },
  depth: 'shallow' | 'deep',
): Generator<Array<Point>> {
  const { portX, targetX } = port;
  const { bottom, top } = rows;
  if (port.straight) {
    if (depth === 'shallow') {
      yield [
        [portX, bottom],
        [portX, top],
      ];
    }
    return;
  }
  const first = depth === 'shallow' ? 0 : LEVELS;
  const last = depth === 'shallow' ? LEVELS : Infinity;
  for (let level = first; level < last; level += 1) {
    const y = bottom + LANE0 + LANE_STEP * level;
    if (y > top - LANE0) {
      return;
    }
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

/** One parent and its delegate lines, in the order of where their children stand. */
interface Family {
  readonly id: string;
  readonly box: Box;
  readonly list: ReadonlyArray<LineSpec>;
}

/** The parents with delegate lines, top to bottom, each with its lines left to right by child. */
const familiesOf = (
  boxes: Readonly<Record<string, Box>>,
  delegates: ReadonlyArray<LineSpec>,
): Array<Family> => {
  const byParent = new Map<string, Array<LineSpec>>();
  for (const spec of delegates) {
    byParent.set(spec.from, [...(byParent.get(spec.from) ?? []), spec]);
  }
  return [...byParent.keys()]
    .map((id) => ({
      id,
      box: boxOf(boxes, id),
      list: [...(byParent.get(id) ?? [])].sort(
        (a, b) => centreX(boxOf(boxes, a.to)) - centreX(boxOf(boxes, b.to)),
      ),
    }))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
};

/** A parent's lines with their ports: one per line, spread evenly along its bottom edge in `list` order. */
const portsOf = (
  ctx: Context,
  family: Family,
  list: ReadonlyArray<LineSpec>,
  landing: ReadonlyMap<string, number>,
): Array<Port> =>
  list.map((spec, i) => {
    const portX = family.box.x + (family.box.w * (i + 1)) / (list.length + 1);
    const targetX = landing.get(spec.id) ?? centreX(boxOf(ctx.boxes, spec.to));
    return { spec, portX, targetX, straight: Math.abs(portX - targetX) < 0.75 };
  });

/**
 * The lines to a child below with room that neither a straight drop nor a one-lane dogleg reaches
 * past the seats, which are the lines that need a gap. The ports here are the even spread in the
 * order of the children, which is where they sit unless a lane reorders them.
 */
const linesNeedingGap = (
  ctx: Context,
  families: ReadonlyArray<Family>,
  landing: ReadonlyMap<string, number>,
): Array<GutterLine> =>
  families.flatMap((family) => {
    const bottom = family.box.y + family.box.h;
    return portsOf(ctx, family, family.list, landing)
      .filter(({ spec }) => boxOf(ctx.boxes, spec.to).y - bottom >= GAP_MIN)
      .filter(
        (port) =>
          firstClear(
            ctx,
            plainRoutes(port, { bottom, top: boxOf(ctx.boxes, port.spec.to).y }, 'shallow'),
            new Set([family.id, port.spec.to]),
            'clean',
          ) === null,
      )
      .map(({ spec, portX, targetX }) => ({
        id: spec.id,
        from: spec.from,
        to: spec.to,
        portX,
        targetX,
      }));
  });

/** Routes one delegate line from its port, claiming its lane, or draws it on a fallback that flags it. */
const routeDelegate = (
  ctx: Context,
  port: Port,
  routing: {
    readonly family: Family;
    readonly lane: GutterLane | undefined;
    readonly nameOf: (id: string) => string;
    readonly sink: Sink;
  },
): void => {
  const { family, lane, nameOf, sink } = routing;
  const parentId = family.id;
  const parent = family.box;
  const bottom = parent.y + parent.h;
  const { lines, errors } = sink;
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
      return;
    }
    const fallback = outerDetour(ctx, ends, 'crossLines') ?? placeholderOuterPath(ctx, ends);
    lines.push({ ...base, pts: fallback, err });
    errors.push(err);
    return;
  }
  // below with room, cheapest family first: the plain drop or a dogleg in the band under the
  // parent, else down a gap lane beside the child, else a dogleg among the seats, else round the
  // chart by a lane along its edge, else the outer route (which can also climb back up to the
  // target)
  const rows = { bottom, top: child.y };
  const routesFor = (strictness: Strictness): Array<Point> | null =>
    firstClear(ctx, plainRoutes(port, rows, 'shallow'), skip, strictness) ??
    (lane === undefined
      ? null
      : firstGutterRoute(ctx, { ...base, portX, targetX }, lane, strictness)) ??
    firstClear(ctx, plainRoutes(port, rows, 'deep'), skip, strictness) ??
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
    return;
  }
  // no clean route: draw it anyway, across other lines if it must. It claims nothing, so it never
  // takes a lane from a line that has a clean route. Only when every route runs into a seat does
  // it go straight down through one.
  const fallback = routesFor('crossLines') ?? plainDrop(port, bottom, child.y);
  lines.push({ ...base, pts: fallback, err });
  errors.push(err);
};

/*
 * Delegate lines leave their parent's bottom edge, one port per line, spread evenly along the edge.
 * A line a straight drop or dogleg cannot reach goes down a lane in a gap beside its child
 * (gutterPlan.ts), else round the outside of the chart. A parent's ports go out in the order of the
 * lanes' x and are served straight lines first, then the left ones from the outside in, then the
 * right ones from the outside in, so lanes nest instead of crossing.
 */
const routeDelegates = (
  ctx: Context,
  delegates: ReadonlyArray<LineSpec>,
  options: {
    readonly nameOf: (id: string) => string;
    readonly sink: Sink;
    readonly useGaps: boolean;
  },
): void => {
  const { nameOf, sink, useGaps } = options;
  const landing = landingXs(ctx.boxes, delegates);
  const families = familiesOf(ctx.boxes, delegates);
  const gaps = useGaps
    ? planGutters(ctx, linesNeedingGap(ctx, families, landing))
    : new Map<string, GutterLane>();
  for (const family of families) {
    const runX = (spec: LineSpec): number =>
      gaps.get(spec.id)?.laneX ?? centreX(boxOf(ctx.boxes, spec.to));
    const list = [...family.list].sort((a, b) => runX(a) - runX(b));
    const ports = portsOf(ctx, family, list, landing);
    const left = ports
      .filter((p) => !p.straight && runX(p.spec) < p.portX)
      .sort((a, b) => runX(a.spec) - runX(b.spec));
    const right = ports
      .filter((p) => !p.straight && runX(p.spec) >= p.portX)
      .sort((a, b) => runX(b.spec) - runX(a.spec));
    for (const port of [...ports.filter((p) => p.straight), ...left, ...right]) {
      routeDelegate(ctx, port, { family, lane: gaps.get(port.spec.id), nameOf, sink });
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
  readonly observes?: ReadonlyArray<LineSpec>;
  /** Delegates drawn out of a side because their target is not below them. */
  readonly across?: ReadonlyArray<LineSpec>;
}

/** Routes every line once, with the gap lanes planned or not. */
const routeOnce = (
  boxes: Readonly<Record<string, Box>>,
  { delegates, consults, observes = [], across = [] }: SceneLines,
  nameOf: (id: string) => string,
  useGaps: boolean,
): Scene => {
  const all = Object.entries(boxes).map(([id, box]) => ({ id, box }));
  const ctx: Context = {
    boxes,
    index: boxIndex(all),
    edges: chartEdges(all),
    taken: noneTaken(),
  };
  const sink: Sink = { lines: [], errors: [] };
  routeDelegates(ctx, delegates, { nameOf, sink, useGaps });
  routeSideLines(
    ctx,
    [
      ...consults.map((spec) => ({ spec, kind: 'consult' as const })),
      ...observes.map((spec) => ({ spec, kind: 'observe' as const })),
      ...across.map((spec) => ({ spec, kind: 'delegate' as const })),
    ],
    nameOf,
    sink,
  );
  return { boxes, lines: sink.lines, errors: sink.errors };
};

/**
 * Routes every line between `boxes`. Delegates are routed first (they own the lanes under their
 * parent), then the side lines: the consults and the across delegates. `nameOf` words the errors.
 */
export const routeScene = (
  boxes: Readonly<Record<string, Box>>,
  lines: SceneLines,
  nameOf: (id: string) => string,
): Scene => {
  const withGaps = routeOnce(boxes, lines, nameOf, true);
  if (withGaps.errors.length === 0) {
    return withGaps;
  }
  // Gap lanes under the parents can crowd the lanes a later line needed, so a scene with a line
  // left on its fallback is routed again without them (dogleg among the seats, else round the
  // chart) and the one with fewer such lines is kept, the gap one on a tie. Only a scene that
  // already failed pays for the second pass: O(1) extra routing passes.
  const withoutGaps = routeOnce(boxes, lines, nameOf, false);
  return withoutGaps.errors.length < withGaps.errors.length ? withoutGaps : withGaps;
};
