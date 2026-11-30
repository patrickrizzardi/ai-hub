/*
 * What every route search shares, for routing.ts and the modules that find its routes: the path
 * helpers, the lanes' spacing, the scene a search runs in (boxes, their index, the segments
 * claimed so far) and the check of a route against it.
 */

import type { BoxIndex, Segment, Taken } from './collisions';
import { hitsAnyBox, overlapsTaken, takeSegment } from './collisions';
import type { Box, Point } from './routing';

// first lane below a box, then the spacing between lanes
export const LANE0 = 9;
export const LANE_STEP = 8;

export type Side = 'l' | 'r';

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

export const pathLength = (pts: ReadonlyArray<Point>): number =>
  segmentsOf(pts).reduce((sum, [a, b]) => sum + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 0);

export interface Context {
  readonly boxes: Readonly<Record<string, Box>>;
  readonly index: BoxIndex;
  readonly edges: { readonly left: number; readonly right: number };
  readonly taken: Taken;
}

export const boxOf = (boxes: Readonly<Record<string, Box>>, id: string): Box => {
  const box = boxes[id];
  if (box === undefined) {
    throw new Error(`The router was given a line to ${id}, which has no box`);
  }
  return box;
};

/** Which of a route's faults rule it out: a box is always one, a line alongside it only for a clean route. */
export type Strictness = 'clean' | 'crossLines';

export const clear = (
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
export const clearAtEnds = (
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

export const claim = (ctx: Context, pts: ReadonlyArray<Point>): void => {
  for (const segment of segmentsOf(pts)) {
    takeSegment(ctx.taken, segment);
  }
};
