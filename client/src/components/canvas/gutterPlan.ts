/*
 * Gap ("gutter") routes for delegate lines, for routing.ts. A seat is placed freely, so the gutters
 * are the gaps between whatever seats stand between a parent and its child. A line to a child that
 * cannot be reached by a straight drop or a one-lane dogleg goes down from its port, across the band
 * under the parent to a lane in the gap beside the child, down that lane, across just above the
 * child, and down onto its top. Nothing loops round the outside of the chart, every line keeps its
 * own lane and port, and no two lines share a segment.
 *
 * Gaps: a line's span runs from just under its parent to just above its child. The seats that meet
 * the span, projected on x, leave free intervals (the gaps); the two nearest each side of the child
 * are its candidates, the one holding the line's own anchor (16px beside the child) first.
 * Cost: a candidate costs the length it adds to the direct run from port to landing, plus half its
 * lane's distance from the child, so the gap beside the child wins a tie. An outer route (beyond the
 * chart's edge) costs OUTSIDE_PENALTY more, and a gap candidate that adds that much or more is
 * dropped, so any clear gap route is cheaper than any outer one and routing.ts may try the families
 * in cost order: straight drop or dogleg, gap route, outer route.
 * Lanes: a gap holds one lane per LANE_STEP of width. Lines are planned in id order, so moving a seat
 * never reshuffles lines that do not touch it. Within a gap, lines turning left (their child on the
 * left of the lane) take the left lanes, the one turning in highest first; lines turning right take
 * the right lanes, the highest on the right. A line that turns in early thus never crosses one that
 * goes further, and each lane sits next to its own child. Two lines turning in at one height take
 * levels so the nearer child's run is lower.
 */

import type { Context, Strictness } from './routeKit';
import { boxOf, clearAtEnds, LANE0, LANE_STEP } from './routeKit';
import type { Box, Point } from './routing';

/** What a run beyond the chart's outer edge costs on top of its length (outerRoutes.ts). */
const OUTSIDE_PENALTY = 400;
/** A lane keeps this far from the seat beside it in a gap, or less in a gap too narrow for it. */
const GAP_EDGE = 12;
/** Beside its child, or past the outermost seat of a span, a lane sits this far from the seat's edge. */
const BESIDE_SEAT = 16;
/** Past the outermost seat in a span nothing bounds the lanes: this much room is offered. */
const OPEN_REACH = 96;
/** The gaps tried on each side of a child. */
const GAPS_PER_SIDE = 2;
/** The lanes of a gap a line may shift along when its planned lane is taken. */
const LANE_SHIFTS = [0, 1, -1, 2, -2, 3, -3] as const;
/** How many band levels under the parent, and turn levels above the child, a route is tried on. */
export const LEVELS = 4;

/** A delegate line that needs a gap: its seats and where it leaves and lands. */
export interface GutterLine {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly portX: number;
  readonly targetX: number;
}

/** A place for a lane: where it runs down, and the bounds of its gap, which it may shift within. */
interface Spot {
  readonly laneX: number;
  readonly low: number;
  readonly high: number;
}

/** A line's planned lane, and the other gaps it may take when that one proves blocked. */
export interface GutterLane extends Spot {
  /** How many levels above the first the line turns in, so lines turning in at one height nest. */
  readonly turnLevel: number;
  readonly spare: ReadonlyArray<Spot>;
}

interface Gap {
  readonly low: number;
  readonly high: number;
}

/**
 * The gaps between the seats that meet the span, left to right, with lanes' room at each end of the
 * span's seats. O(n log n) time in the seats met, O(n) memory.
 */
const gapsInSpan = (
  boxes: Readonly<Record<string, Box>>,
  span: { readonly top: number; readonly bottom: number; readonly skip: ReadonlySet<string> },
): Array<Gap> => {
  const met = Object.entries(boxes)
    .filter(
      ([id, box]) => !span.skip.has(id) && box.y + box.h + 4 > span.top && box.y - 4 < span.bottom,
    )
    .map(([, box]) => box)
    .sort((a, b) => a.x - b.x);
  const [first] = met;
  if (first === undefined) {
    return [];
  }
  const gaps: Array<Gap> = [
    { low: first.x - BESIDE_SEAT - OPEN_REACH, high: first.x - BESIDE_SEAT },
  ];
  let right = first.x + first.w;
  for (const box of met.slice(1)) {
    const width = box.x - right;
    // under 8px not even a lane with the clearance every line keeps from a seat fits
    if (width > 8) {
      const edge = Math.min(GAP_EDGE, width / 2);
      gaps.push({ low: right + edge, high: box.x - edge });
    }
    right = Math.max(right, box.x + box.w);
  }
  gaps.push({ low: right + BESIDE_SEAT, high: right + BESIDE_SEAT + OPEN_REACH });
  return gaps;
};

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

/** A candidate for one line: a gap, the side of the child its lane is anchored at, and its cost. */
interface Candidate {
  readonly gap: Gap;
  readonly laneX: number;
  readonly cost: number;
}

/**
 * The line's candidate gaps, cheapest first: on each side of the child the GAPS_PER_SIDE gaps nearest
 * its anchor, each with the lane nearest the anchor that fits.
 */
const candidatesOf = (gaps: ReadonlyArray<Gap>, child: Box, line: GutterLine): Array<Candidate> => {
  const direct = Math.abs(line.portX - line.targetX);
  const found: Array<Candidate> = [];
  for (const anchor of [child.x - BESIDE_SEAT, child.x + child.w + BESIDE_SEAT]) {
    const near = [...gaps]
      .sort(
        (a, b) =>
          Math.abs(clamp(anchor, a.low, a.high) - anchor) -
          Math.abs(clamp(anchor, b.low, b.high) - anchor),
      )
      .slice(0, GAPS_PER_SIDE);
    for (const gap of near) {
      const laneX = clamp(anchor, gap.low, gap.high);
      const extra = Math.abs(line.portX - laneX) + Math.abs(laneX - line.targetX) - direct;
      if (extra < OUTSIDE_PENALTY) {
        found.push({ gap, laneX, cost: extra + 0.5 * Math.abs(laneX - line.targetX) });
      }
    }
  }
  return found.sort((a, b) => a.cost - b.cost);
};

/** Down from the port, across, down a lane, across above the child, down onto it: the gap route's shape. */
const gutterPath = (
  line: GutterLine,
  rows: { readonly bottom: number; readonly top: number },
  at: { readonly laneX: number; readonly band: number; readonly turn: number },
): Array<Point> => {
  const y1 = rows.bottom + LANE0 + LANE_STEP * at.band;
  const y2 = rows.top - LANE0 - LANE_STEP * at.turn;
  return [
    [line.portX, rows.bottom],
    [line.portX, y1],
    [at.laneX, y1],
    [at.laneX, y2],
    [line.targetX, y2],
    [line.targetX, rows.top],
  ];
};

/**
 * A spot's routes in the order to try them: its lane on every level pair, then the lanes either
 * side of it, each shift staying inside its gap.
 */
const gutterRoutes = function* (
  line: GutterLine,
  rows: { readonly bottom: number; readonly top: number },
  at: { readonly spot: Spot; readonly turnLevel: number },
): Generator<Array<Point>> {
  const { spot, turnLevel } = at;
  for (const shift of LANE_SHIFTS) {
    const laneX = spot.laneX + shift * LANE_STEP;
    if (laneX < spot.low || laneX > spot.high) {
      continue;
    }
    for (let band = 0; band < LEVELS; band += 1) {
      for (let turn = turnLevel; turn < turnLevel + LEVELS; turn += 1) {
        const y1 = rows.bottom + LANE0 + LANE_STEP * band;
        const y2 = rows.top - LANE0 - LANE_STEP * turn;
        if (y2 - y1 >= 5) {
          yield gutterPath(line, rows, { laneX, band, turn });
        }
      }
    }
  }
};

/** The first gap route that is clear by `strictness`, or null: every route is checked against the seats and claimed lines. */
export const firstGutterRoute = (
  ctx: Context,
  line: GutterLine,
  lane: GutterLane,
  strictness: Strictness,
): Array<Point> | null => {
  const rows = {
    bottom: boxOf(ctx.boxes, line.from).y + boxOf(ctx.boxes, line.from).h,
    top: boxOf(ctx.boxes, line.to).y,
  };
  const spots = [
    { spot: lane, turnLevel: lane.turnLevel },
    ...lane.spare.map((spot) => ({ spot, turnLevel: 0 })),
  ];
  for (const at of spots) {
    for (const pts of gutterRoutes(line, rows, at)) {
      if (clearAtEnds(ctx, pts, line, strictness)) {
        return pts;
      }
    }
  }
  return null;
};

/** What planning keeps of a line it has given a gap. */
interface Assigned {
  readonly line: GutterLine;
  readonly candidate: Candidate;
  readonly turnY: number;
  readonly spare: ReadonlyArray<Spot>;
}

/**
 * The lanes of one gap, left to right: lines turning left first, the one turning in highest on the
 * left, then lines turning right, the one turning in highest on the right. Each lane sits at its
 * line's own anchor where it fits, and the lanes are then pushed apart to LANE_STEP inside the gap.
 */
const lanesOfGap = (gap: Gap, members: ReadonlyArray<Assigned>): Map<string, GutterLane> => {
  const turningLeft = members
    .filter(({ line, candidate }) => line.targetX < candidate.laneX)
    .sort((a, b) => a.turnY - b.turnY || compareIds(a.line.id, b.line.id));
  const turningRight = members
    .filter(({ line, candidate }) => line.targetX >= candidate.laneX)
    .sort((a, b) => b.turnY - a.turnY || compareIds(a.line.id, b.line.id));
  const ordered = [...turningLeft, ...turningRight];
  const xs = ordered.map(({ candidate }) => clamp(candidate.laneX, gap.low, gap.high));
  for (let i = 1; i < xs.length; i += 1) {
    xs[i] = Math.max(xs[i] ?? 0, (xs[i - 1] ?? 0) + LANE_STEP);
  }
  for (let i = xs.length - 1; i >= 0; i -= 1) {
    xs[i] = Math.min(xs[i] ?? 0, i === xs.length - 1 ? gap.high : (xs[i + 1] ?? 0) - LANE_STEP);
  }
  const lanes = new Map<string, GutterLane>();
  ordered.forEach(({ line, turnY, spare }, i) => {
    // among lines turning in at one height the nearer child's run is lowest: levels fall to the
    // right among those turning left, and rise to the right among those turning right
    const left = i < turningLeft.length;
    const peers = ordered.filter(
      (other, j) => other.turnY === turnY && j < turningLeft.length === left,
    );
    const rank = peers.findIndex((other) => other.line.id === line.id);
    lanes.set(line.id, {
      laneX: xs[i] ?? gap.low,
      turnLevel: left ? peers.length - 1 - rank : rank,
      low: gap.low,
      high: gap.high,
      spare,
    });
  });
  return lanes;
};

const compareIds = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

const gapKey = (gap: Gap): string => `${gap.low.toFixed(1)}:${gap.high.toFixed(1)}`;

/**
 * Plans a gap lane for each of `lines`, which are those a straight drop or one-lane dogleg cannot
 * reach. Lines go in id order; each takes its cheapest candidate gap that has a lane to spare and a
 * route to its child, and a line with none gets no plan, so routing.ts falls back to the outer
 * routes. O(L * (n log n + C)) time for L lines, n seats, C candidate routes checked, O(L + n) memory.
 */
export const planGutters = (
  ctx: Context,
  lines: ReadonlyArray<GutterLine>,
): Map<string, GutterLane> => {
  const byGap = new Map<string, { gap: Gap; members: Array<Assigned> }>();
  const sorted = [...lines].sort((a, b) => compareIds(a.id, b.id));
  for (const line of sorted) {
    const parent = boxOf(ctx.boxes, line.from);
    const child = boxOf(ctx.boxes, line.to);
    const rows = { bottom: parent.y + parent.h, top: child.y };
    const gaps = gapsInSpan(ctx.boxes, {
      top: rows.bottom + LANE0,
      bottom: rows.top - LANE0,
      skip: new Set([line.from, line.to]),
    });
    const candidates = candidatesOf(gaps, child, line);
    for (const candidate of candidates) {
      const key = gapKey(candidate.gap);
      const held = byGap.get(key) ?? { gap: candidate.gap, members: [] };
      const capacity = Math.floor((candidate.gap.high - candidate.gap.low) / LANE_STEP) + 1;
      const hasRoute =
        firstGutterRoute(
          ctx,
          line,
          {
            laneX: candidate.laneX,
            turnLevel: 0,
            low: candidate.gap.low,
            high: candidate.gap.high,
            spare: [],
          },
          'clean',
        ) !== null;
      if (held.members.length < capacity && hasRoute) {
        const spare = candidates
          .filter((other) => gapKey(other.gap) !== key)
          .map(({ gap, laneX }) => ({ laneX, low: gap.low, high: gap.high }));
        held.members.push({ line, candidate, turnY: child.y, spare });
        byGap.set(key, held);
        break;
      }
    }
  }
  const planned = new Map<string, GutterLane>();
  for (const { gap, members } of byGap.values()) {
    for (const [id, lane] of lanesOfGap(gap, members)) {
      planned.set(id, lane);
    }
  }
  return planned;
};
