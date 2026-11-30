/*
 * The ways round the outside of the chart for a delegate line: down to a lane under the delegator,
 * out to a lane beyond the outer edge of every box, along it, back in along a lane above the target
 * and down onto it. Tried only when no route nearer the target is clear.
 */

import type { Placed } from './collisions';
import { boxOf, cleanPath, clearAtEnds, LANE0, LANE_STEP, pathLength } from './routeKit';
import type { Box, Point } from './routing';
import type { Context, Side, Strictness } from './routeKit';

// how many lanes under the delegator and above the target a route is tried on: a fallback that may
// cross lines goes further, to get past seats that wall the nearest lanes in
const LANES = 6;
const FALLBACK_LANES = 14;

/** A delegate line's two ends: the boxes, the port it leaves from and where it lands. */
export interface Ends {
  readonly from: string;
  readonly to: string;
  readonly portX: number;
  readonly targetX: number;
}

/** The outer edges of every box: the first lane beyond the chart runs 16px past them. */
export const chartEdges = (
  all: ReadonlyArray<Placed>,
): { readonly left: number; readonly right: number } => ({
  left: Math.min(...all.map(({ box }) => box.x)),
  right: Math.max(...all.map(({ box }) => box.x + box.w)),
});

/** Where the lane beyond the chart's edge runs, `o` steps out from the first one. */
export const laneX = (edges: { left: number; right: number }, side: Side, o: number): number =>
  side === 'l' ? edges.left - 16 - LANE_STEP * o : edges.right + 16 + LANE_STEP * o;

/** One outer detour's lanes: `y1` under the delegator, `x` beyond the chart, `y2` above the target. */
export interface Lanes {
  readonly x: number;
  readonly y1: number;
  readonly y2: number;
}

/*
 * Down from the delegator's bottom to its lane under it, out to the lane beyond the outer edge of
 * every box, along it (up or down) to the lane above the target, across, and down onto the target's
 * top edge, so the arrowhead always points down.
 */
export const outerPath = (ends: Ends, from: Box, to: Box, { x, y1, y2 }: Lanes): Array<Point> =>
  cleanPath([
    [ends.portX, from.y + from.h],
    [ends.portX, y1],
    [x, y1],
    [x, y2],
    [ends.targetX, y2],
    [ends.targetX, to.y],
  ]);

/** The outer path on the first lanes of the left side: the last resort for a line with no route at all. */
export const placeholderOuterPath = (ctx: Context, ends: Ends): Array<Point> => {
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
export const outerDetour = (
  ctx: Context,
  ends: Ends,
  strictness: Strictness,
): Array<Point> | null => {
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

/*
 * A way round when neither the straight line nor the one-lane dogleg is clear: down to a lane under
 * the parent, out to a lane along the left or right edge of every box, down it, back in along a lane
 * above the child, and down onto the child. The narrowest detour is tried first.
 */
export const detourRoutes = function* (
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
