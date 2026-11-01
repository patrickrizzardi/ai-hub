/*
 * Line routing for a canvas of boxes, ported from the approved mockup (docs/mockups/org-chart.html,
 * "router"). Every line is orthogonal, gets its own lane and its own port, and never enters a box
 * or shares a segment with another line, so a leader with five reports draws five separate lines
 * and never one trunk. A line that cannot be routed comes back with `err` (a reason in words) and a
 * placeholder path; the caller decides whether that blocks an edit.
 *
 * Pure: boxes in, paths out. The design view uses it for seats; the running view and the projects
 * page reuse it for their session nodes.
 */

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
  /** Why the line has no clear path; `pts` is then only where it would have gone. */
  readonly err?: string;
}

export interface Scene {
  readonly boxes: Readonly<Record<string, Box>>;
  readonly lines: ReadonlyArray<RoutedLine>;
  readonly errors: ReadonlyArray<string>;
  /**
   * Lines that only found a path by going round: a delegate by a lane along the chart's edge, a
   * consult round the outside of both seats. Worded as the error the line would have had, so an
   * editor can refuse an edit that leaves a line needing one.
   */
  readonly detours: ReadonlyArray<string>;
}

/** A delegate sits at least this far below its delegator. */
export const GAP_MIN = 48;
// first lane below a box, then the spacing between lanes
const LANE0 = 9;
const LANE_STEP = 8;
// clearance a line keeps from a box, and how far apart parallel lines stay
const CLEAR = 4;
const SEP = 6;

const near = (a: number, b: number, tolerance = 0.01): boolean => Math.abs(a - b) < tolerance;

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

type Segment = readonly [Point, Point];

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

const isHorizontal = (segment: Segment): boolean => near(segment[0][1], segment[1][1]);

/** Whether the segment runs through the box grown by `margin` on every side. */
export const segmentHitsBox = (segment: Segment, box: Box, margin: number): boolean => {
  const [a, b] = segment;
  const x1 = box.x - margin;
  const x2 = box.x + box.w + margin;
  const y1 = box.y - margin;
  const y2 = box.y + box.h + margin;
  if (isHorizontal(segment)) {
    return a[1] > y1 && a[1] < y2 && Math.max(a[0], b[0]) > x1 && Math.min(a[0], b[0]) < x2;
  }
  return a[0] > x1 && a[0] < x2 && Math.max(a[1], b[1]) > y1 && Math.min(a[1], b[1]) < y2;
};

/** Whether two parallel segments, closer than `tolerance`, run alongside each other. */
export const segmentsOverlap = (s: Segment, t: Segment, tolerance: number): boolean => {
  const horizontal = isHorizontal(s);
  if (horizontal !== isHorizontal(t)) {
    return false;
  }
  const across = horizontal ? 1 : 0;
  const along = horizontal ? 0 : 1;
  if (Math.abs(s[0][across] - t[0][across]) > tolerance) {
    return false;
  }
  const lo = Math.max(Math.min(s[0][along], s[1][along]), Math.min(t[0][along], t[1][along]));
  const hi = Math.min(Math.max(s[0][along], s[1][along]), Math.max(t[0][along], t[1][along]));
  return hi - lo > 1;
};

/** Where routing puts what it finds. */
interface Sink {
  readonly lines: Array<RoutedLine>;
  readonly errors: Array<string>;
  readonly detours: Array<string>;
}

interface Context {
  readonly boxes: Readonly<Record<string, Box>>;
  readonly ids: ReadonlyArray<string>;
  readonly taken: Array<Segment>;
}

const boxOf = (boxes: Readonly<Record<string, Box>>, id: string): Box => {
  const box = boxes[id];
  if (box === undefined) {
    throw new Error(`The router was given a line to ${id}, which has no box`);
  }
  return box;
};

const clear = (ctx: Context, pts: ReadonlyArray<Point>, skip: ReadonlySet<string>): boolean =>
  segmentsOf(pts).every(
    (segment) =>
      ctx.ids.every(
        (id) => skip.has(id) || !segmentHitsBox(segment, boxOf(ctx.boxes, id), CLEAR),
      ) && ctx.taken.every((other) => !segmentsOverlap(segment, other, SEP)),
  );

const claim = (ctx: Context, pts: ReadonlyArray<Point>): void => {
  ctx.taken.push(...segmentsOf(pts));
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
 * when a seat takes a line from the owner as well as from its delegator.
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
  const { lines, errors, detours } = sink;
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
      if (child.y - bottom < GAP_MIN) {
        const err = `${nameOf(port.spec.to)} sits too close to ${nameOf(parentId)}. Delegate lines point down, so a delegate needs room below its delegator.`;
        lines.push({
          ...base,
          pts: [
            [portX, bottom],
            [portX, bottom + 1],
            [targetX, bottom + 1],
            [targetX, child.y],
          ],
          err,
        });
        errors.push(err);
        continue;
      }
      let pts = firstClear(ctx, plainRoutes(port, bottom, child.y), skip);
      const err = `The delegate line from ${nameOf(parentId)} to ${nameOf(port.spec.to)} has no clear path: another seat or line is in the way.`;
      if (pts === null) {
        // the simple shapes are blocked: go around the whole chart instead, by a lane along its edge
        pts = firstClear(ctx, detourRoutes(ctx, { portX, bottom, targetX, top: child.y }), skip);
        if (pts !== null) {
          detours.push(err);
        }
      }
      if (pts !== null) {
        claim(ctx, pts);
        lines.push({ ...base, pts });
        continue;
      }
      lines.push({
        ...base,
        pts: port.straight
          ? [
              [portX, bottom],
              [portX, child.y],
            ]
          : [
              [portX, bottom],
              [portX, bottom + LANE0],
              [targetX, bottom + LANE0],
              [targetX, child.y],
            ],
        err,
      });
      errors.push(err);
    }
  }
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
  const all = ctx.ids.map((id) => boxOf(ctx.boxes, id));
  const left = Math.min(...all.map((b) => b.x));
  const right = Math.max(...all.map((b) => b.x + b.w));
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

/* The first of a few candidate routes that is clear, or null. */
const firstClear = (
  ctx: Context,
  candidates: Iterable<Array<Point>>,
  skip: ReadonlySet<string>,
): Array<Point> | null => {
  for (const candidate of candidates) {
    if (clear(ctx, candidate, skip)) {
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
  const { lines, errors, detours } = sink;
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
    const planned = firstClear(
      ctx,
      plan.mode === 'Z' ? zRoutes(xa, xb, y1, y2) : cRoutes({ xa, xb, y1, y2 }, plan.fromSide),
      skip,
    );
    const pts = planned ?? firstClear(ctx, around('r'), skip) ?? firstClear(ctx, around('l'), skip);
    if (pts !== null) {
      if (planned === null) {
        detours.push(err);
      }
      claim(ctx, pts);
      lines.push({ ...base, pts });
      continue;
    }
    lines.push({
      ...base,
      pts: near(y1, y2, 0.5)
        ? [
            [xa, y1],
            [xb, y2],
          ]
        : [
            [xa, y1],
            [xa, y2],
            [xb, y2],
          ],
      err,
    });
    errors.push(err);
  }
};

/** The lines to route, by how they leave their boxes. */
export interface SceneLines {
  /** Down from the bottom of the parent to the top of a child below it. */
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
  const ctx: Context = { boxes, ids: Object.keys(boxes), taken: [] };
  const sink: Sink = { lines: [], errors: [], detours: [] };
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
  return { boxes, lines: sink.lines, errors: sink.errors, detours: sink.detours };
};

/**
 * The faults in a routed scene, each in words: a line with no route, a segment inside a box, two
 * lines sharing a segment. Empty when the scene is clean.
 */
export const sceneFaults = (scene: Scene): Array<string> => {
  const faults: Array<string> = [];
  const tolerance = 0.6;
  for (const line of scene.lines) {
    if (line.err !== undefined) {
      faults.push(`line ${line.id} has no route: ${line.err}`);
    }
    segmentsOf(line.pts).forEach((segment, index) => {
      for (const [id, box] of Object.entries(scene.boxes)) {
        if (segmentHitsBox(segment, box, -tolerance)) {
          faults.push(`line ${line.id} segment ${index} enters box ${id}`);
        }
      }
    });
  }
  scene.lines.forEach((a, i) => {
    for (const b of scene.lines.slice(i + 1)) {
      const shared = segmentsOf(a.pts).some((s) =>
        segmentsOf(b.pts).some((t) => segmentsOverlap(s, t, tolerance)),
      );
      if (shared) {
        faults.push(`lines ${a.id} and ${b.id} share a segment`);
      }
    }
  });
  return faults;
};

const r1 = (n: number): number => Math.round(n * 10) / 10;

const manhattan = (a: Point, b: Point): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

/** The SVG path for a polyline, its corners rounded with radius `radius`. */
export const pathData = (pts: ReadonlyArray<Point>, radius = 6): string => {
  const clean = cleanPath(pts);
  const [first] = clean;
  const last = clean.at(-1);
  if (first === undefined || last === undefined) {
    return '';
  }
  let d = `M${r1(first[0])} ${r1(first[1])}`;
  for (let i = 1; i < clean.length - 1; i += 1) {
    const a = clean[i - 1];
    const b = clean[i];
    const c = clean[i + 1];
    if (a === undefined || b === undefined || c === undefined) {
      continue;
    }
    const l1 = manhattan(a, b);
    const l2 = manhattan(b, c);
    const rr = Math.min(radius, l1 / 2, l2 / 2);
    d += ` L${r1(b[0] + ((a[0] - b[0]) / l1) * rr)} ${r1(b[1] + ((a[1] - b[1]) / l1) * rr)}`;
    d += ` Q${r1(b[0])} ${r1(b[1])} ${r1(b[0] + ((c[0] - b[0]) / l2) * rr)} ${r1(b[1] + ((c[1] - b[1]) / l2) * rr)}`;
  }
  return `${d} L${r1(last[0])} ${r1(last[1])}`;
};

/**
 * Where a label sits on a line: `frac` of the way along its last segment, or the middle of its
 * longest segment when the last is too short to hold one.
 */
export const chipPoint = (pts: ReadonlyArray<Point>, frac: number): { x: number; y: number } => {
  const segments = segmentsOf(pts);
  const last = segments.at(-1);
  if (last === undefined) {
    return { x: 0, y: 0 };
  }
  let [a, b] = last;
  let at = frac;
  if (manhattan(a, b) < 30) {
    const longest = segments.reduce((best, s) => (manhattan(...s) > manhattan(...best) ? s : best));
    [a, b] = longest;
    at = 0.5;
  }
  return { x: a[0] + (b[0] - a[0]) * at, y: a[1] + (b[1] - a[1]) * at };
};

/** The point halfway along a path, where a line's popover anchors. */
export const midPoint = (pts: ReadonlyArray<Point>): { x: number; y: number } => {
  const clean = cleanPath(pts);
  const total = clean.slice(1).reduce((sum, p, i) => sum + manhattan(clean[i] ?? p, p), 0);
  let walked = 0;
  for (let i = 0; i < clean.length - 1; i += 1) {
    const a = clean[i];
    const b = clean[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    const d = manhattan(a, b);
    if (walked + d >= total / 2) {
      const f = d === 0 ? 0 : (total / 2 - walked) / d;
      return { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f };
    }
    walked += d;
  }
  const [start] = clean;
  return { x: start?.[0] ?? 0, y: start?.[1] ?? 0 };
};
