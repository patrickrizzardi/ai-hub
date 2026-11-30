/*
 * The band under a parent, where its lines run across from their ports to their lanes: how the ports
 * spread along the parent's bottom edge, and which lane of the band (a "level") each run takes so
 * that no line crosses another it need not. Shared by the Running view's wrapped blocks and the
 * canvas router's gap routes. Pure geometry.
 */

/** A port keeps this far from any gutter lane, so its drop never runs along one. */
const PORT_CLEAR = 1.5;
/** Two runs on one y keep this far apart. */
const RUN_GAP = 8;

/** A line's run across the band: from its port to the lane it drops down, at a level of the band. */
export interface BandRun {
  readonly laneX: number;
  portX: number;
  /** Where its run across the band sits, as a count of lanes below the first. */
  level: number;
}

/** n positions spread evenly over [low, high], leaving out PORT_CLEAR around each `avoid` point. */
export const spreadClear = (
  low: number,
  high: number,
  avoid: ReadonlyArray<number>,
  n: number,
): Array<number> => {
  const free: Array<readonly [number, number]> = [];
  let from = low;
  for (const x of [...avoid].sort((a, b) => a - b)) {
    if (x + PORT_CLEAR > from && x - PORT_CLEAR < high) {
      if (x - PORT_CLEAR > from) {
        free.push([from, x - PORT_CLEAR]);
      }
      from = Math.max(from, x + PORT_CLEAR);
    }
  }
  if (high > from) {
    free.push([from, high]);
  }
  const total = free.reduce((sum, [a, b]) => sum + (b - a), 0);
  // lanes crowding out the whole edge (hundreds of delegates in one column) leave nothing to avoid
  const ranges: ReadonlyArray<readonly [number, number]> = total > 0 ? free : [[low, high]];
  const length = total > 0 ? total : high - low;
  return Array.from({ length: n }, (_, i) => {
    let left = (length * (i + 0.5)) / n;
    for (const [a, b] of ranges) {
      if (left <= b - a) {
        return a + left;
      }
      left -= b - a;
    }
    return high;
  });
};

const runOf = (entry: BandRun): readonly [number, number] =>
  [Math.min(entry.portX, entry.laneX), Math.max(entry.portX, entry.laneX)] as const;

const runsOverlap = (a: BandRun, b: BandRun): boolean => {
  const [aLow, aHigh] = runOf(a);
  const [bLow, bHigh] = runOf(b);
  return aLow - RUN_GAP < bHigh && bLow - RUN_GAP < aHigh;
};

/**
 * Gives each line its lane in the band. Lines leaning the same way are placed in the order a line
 * further from the parent's middle comes first, each below every placed line its run overlaps, which
 * is the order that crosses nothing; a lane already holding a run too close is skipped. O(n^2) time
 * in the delegates, O(n) memory.
 */
export const assignLevels = (entries: ReadonlyArray<BandRun>): number => {
  const left = entries.filter((entry) => entry.laneX < entry.portX);
  const right = entries.filter((entry) => entry.laneX > entry.portX).reverse();
  const placed: Array<BandRun> = [];
  let deepest = 0;
  for (const group of [left, right]) {
    const sameWay: Array<BandRun> = [];
    for (const entry of group) {
      let level = Math.max(
        0,
        ...sameWay.filter((other) => runsOverlap(entry, other)).map((other) => other.level + 1),
      );
      while (placed.some((other) => other.level === level && runsOverlap(entry, other))) {
        level += 1;
      }
      entry.level = level;
      deepest = Math.max(deepest, level);
      sameWay.push(entry);
      placed.push(entry);
    }
  }
  return deepest;
};
