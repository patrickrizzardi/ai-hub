/*
 * What a routed line may not touch, for routing.ts: a box, grown by CLEAR on every side, and a
 * segment another line has claimed, closer than SEP alongside it. Both are filed by where they sit,
 * so each check of a route visits only what is near it.
 */

import type { Box, Point } from './routing';

// clearance a line keeps from a box, and how far apart parallel lines stay
export const CLEAR = 4;
export const SEP = 6;

export const near = (a: number, b: number, tolerance = 0.01): boolean =>
  Math.abs(a - b) < tolerance;

export type Segment = readonly [Point, Point];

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

export interface Placed {
  readonly id: string;
  readonly box: Box;
}

/*
 * The boxes, findable by where a segment runs. Every route tried is checked against the boxes, and a
 * line with no clear path tries several hundred routes, so a check that walked every box made a chart
 * of a few hundred sessions take seconds. A horizontal segment can only hit a box whose band (grown
 * by CLEAR) holds its y, so the boxes are filed under each band of BAND px they reach, sorted by their
 * left edge, and the same again by column for vertical segments. A lookup returns every box the
 * segment could hit and segmentHitsBox decides, so the answer is the one a walk over every box gives.
 */
const BAND = 8;

interface Lane {
  // the boxes filed in this band, by the near edge along the segment (grown by CLEAR)
  readonly entries: Array<{ readonly lo: number; readonly placed: Placed }>;
  // the longest box along this band, so a lookup knows how far back a box can start and still reach
  span: number;
}

const bandOf = (v: number): number => Math.floor(v / BAND);

const fileBoxes = (all: ReadonlyArray<Placed>, horizontal: boolean): Map<number, Lane> => {
  const lanes = new Map<number, Lane>();
  for (const placed of all) {
    const { box } = placed;
    const [across, acrossSize, along, alongSize] = horizontal
      ? [box.y, box.h, box.x, box.w]
      : [box.x, box.w, box.y, box.h];
    // the same sums segmentHitsBox makes, so a y strictly inside the grown box is in one of these bands
    const first = bandOf(across - CLEAR);
    const last = bandOf(across + acrossSize + CLEAR);
    for (let band = first; band <= last; band += 1) {
      const lane = lanes.get(band) ?? { entries: [], span: 0 };
      lane.entries.push({ lo: along - CLEAR, placed });
      lane.span = Math.max(lane.span, alongSize + 2 * CLEAR);
      lanes.set(band, lane);
    }
  }
  for (const lane of lanes.values()) {
    lane.entries.sort((a, b) => a.lo - b.lo);
  }
  return lanes;
};

/** The first entry whose `lo` is at least `value`. */
const lowerBound = (entries: ReadonlyArray<{ readonly lo: number }>, value: number): number => {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((entries[mid]?.lo ?? Infinity) < value) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
};

export interface BoxIndex {
  readonly rows: Map<number, Lane>;
  readonly columns: Map<number, Lane>;
}

/** Whether the segment hits a box, grown by CLEAR, that `exempt` does not excuse. */
export const hitsAnyBox = (
  index: BoxIndex,
  segment: Segment,
  exempt: (id: string) => boolean,
): boolean => {
  const horizontal = isHorizontal(segment);
  const [a, b] = segment;
  const across = horizontal ? a[1] : a[0];
  const from = horizontal ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
  const to = horizontal ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
  const lane = (horizontal ? index.rows : index.columns).get(bandOf(across));
  if (lane === undefined) {
    return false;
  }
  const { entries } = lane;
  for (let i = lowerBound(entries, from - lane.span - 1); i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry === undefined || entry.lo > to + 1) {
      break;
    }
    const { id, box } = entry.placed;
    if (!exempt(id) && segmentHitsBox(segment, box, CLEAR)) {
      return true;
    }
  }
  return false;
};

/*
 * The segments lines have claimed, filed by the line they run along (y for a horizontal one, x for a
 * vertical one) in buckets of SEP px, so a new segment is compared only with the claimed ones close
 * enough to run alongside it, and segmentsOverlap decides as before.
 */
export interface Taken {
  readonly rows: Map<number, Array<Segment>>;
  readonly columns: Map<number, Array<Segment>>;
}

const bucketOf = (v: number): number => Math.floor(v / SEP);

export const takeSegment = (taken: Taken, segment: Segment): void => {
  const horizontal = isHorizontal(segment);
  const key = bucketOf(horizontal ? segment[0][1] : segment[0][0]);
  const map = horizontal ? taken.rows : taken.columns;
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [segment]);
  } else {
    list.push(segment);
  }
};

/** Whether the segment runs alongside one already claimed. */
export const overlapsTaken = (taken: Taken, segment: Segment): boolean => {
  const horizontal = isHorizontal(segment);
  const across = horizontal ? segment[0][1] : segment[0][0];
  const map = horizontal ? taken.rows : taken.columns;
  // one bucket either side of the tolerance as well, so rounding at a bucket's edge leaves none out
  const last = bucketOf(across + SEP) + 1;
  for (let key = bucketOf(across - SEP) - 1; key <= last; key += 1) {
    const list = map.get(key);
    if (list !== undefined && list.some((other) => segmentsOverlap(segment, other, SEP))) {
      return true;
    }
  }
  return false;
};

/** The boxes filed for hitsAnyBox. */
export const boxIndex = (all: ReadonlyArray<Placed>): BoxIndex => ({
  rows: fileBoxes(all, true),
  columns: fileBoxes(all, false),
});

/** No segment claimed yet. */
export const noneTaken = (): Taken => ({ rows: new Map(), columns: new Map() });
