/*
 * A three-way merge of a text by lines, like diff3 (used by threeWayMerge.ts for a library item's
 * text fields). Pure.
 *
 * The hunks of both sides against the base are swept together; hunks that overlap or touch (their
 * base ranges meet, an insertion at the edge of the other's change included) form one region. A
 * region only one side changed takes that side; one both changed to the same lines takes them once;
 * any other is a clash, and keeps the `ours` lines. Touching edits clash on purpose, as in git: two
 * changes on neighbouring lines are not known to be independent.
 */

// One clashing hunk of a text, by its first line in `base` (1-based).
export interface TextHunk {
  baseLine: number;
  ours: string;
  theirs: string;
}

// A text longer than this many line pairs is not diffed line by line (the table would be the size
// of the text squared): its middle counts as one hunk, so a side that did not touch it still merges.
export const MAX_TABLE_CELLS = 4_000_000;

interface Hunk {
  // the base lines [baseStart, baseEnd) the side replaced with its lines [sideStart, sideEnd)
  baseStart: number;
  baseEnd: number;
  sideStart: number;
  sideEnd: number;
}

type Lines = ReadonlyArray<string>;

// The lines the two share at their start and at their end, so only the middle is diffed.
const sharedEnds = (base: Lines, side: Lines): { head: number; tail: number } => {
  let head = 0;
  while (head < base.length && head < side.length && base[head] === side[head]) head += 1;
  let tail = 0;
  while (
    tail < base.length - head &&
    tail < side.length - head &&
    base[base.length - 1 - tail] === side[side.length - 1 - tail]
  ) {
    tail += 1;
  }
  return { head, tail };
};

// table[i * (m + 1) + j]: the length of the longest common subsequence of a[i..] and b[j..].
const lcsTable = (a: Lines, b: Lines): Uint32Array => {
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  return table;
};

// Whether the walk through the table drops the base line (true) or adds the side line (false).
const dropsBaseLine = (
  table: Uint32Array,
  position: { i: number; j: number },
  size: { n: number; m: number },
): boolean => {
  const width = size.m + 1;
  const { i, j } = position;
  const down = i < size.n ? (table[(i + 1) * width + j] ?? 0) : -1;
  const right = j < size.m ? (table[i * width + j + 1] ?? 0) : -1;
  return j >= size.m || (i < size.n && down >= right);
};

/*
 * The hunks that turn `base` into `side`, by the longest common subsequence of the lines after the
 * shared head and tail are cut off. O(n*m) time and memory for the middle, capped by
 * MAX_TABLE_CELLS, past which the whole middle is one hunk.
 */
const hunksOf = (base: Lines, side: Lines): Array<Hunk> => {
  const { head, tail } = sharedEnds(base, side);
  const baseMiddle = base.slice(head, base.length - tail);
  const sideMiddle = side.slice(head, side.length - tail);
  const size = { n: baseMiddle.length, m: sideMiddle.length };
  if (size.n === 0 && size.m === 0) return [];
  if ((size.n + 1) * (size.m + 1) > MAX_TABLE_CELLS) {
    return [{ baseStart: head, baseEnd: head + size.n, sideStart: head, sideEnd: head + size.m }];
  }
  const table = lcsTable(baseMiddle, sideMiddle);
  const hunks: Array<Hunk> = [];
  let open: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < size.n || j < size.m) {
    if (i < size.n && j < size.m && baseMiddle[i] === sideMiddle[j]) {
      if (open !== null) hunks.push(open);
      open = null;
      i += 1;
      j += 1;
      continue;
    }
    open ??= { baseStart: head + i, baseEnd: head + i, sideStart: head + j, sideEnd: head + j };
    if (dropsBaseLine(table, { i, j }, size)) {
      i += 1;
      open.baseEnd = head + i;
    } else {
      j += 1;
      open.sideEnd = head + j;
    }
  }
  if (open !== null) hunks.push(open);
  return hunks;
};

// How many lines the hunks add (negative: remove).
const growth = (hunks: ReadonlyArray<Hunk>): number =>
  hunks.reduce(
    (sum, hunk) => sum + (hunk.sideEnd - hunk.sideStart) - (hunk.baseEnd - hunk.baseStart),
    0,
  );

interface Region {
  start: number;
  end: number;
  ours: Array<Hunk>;
  theirs: Array<Hunk>;
}

/*
 * The next region of both sides' hunks from the cursors on: the first hunk and every hunk that
 * overlaps or touches the range so far, from either side.
 */
const nextRegion = (
  oursHunks: ReadonlyArray<Hunk>,
  theirsHunks: ReadonlyArray<Hunk>,
  cursor: { ours: number; theirs: number },
): Region => {
  const nextOurs = oursHunks[cursor.ours];
  const nextTheirs = theirsHunks[cursor.theirs];
  const first =
    nextOurs !== undefined &&
    (nextTheirs === undefined || nextOurs.baseStart <= nextTheirs.baseStart)
      ? nextOurs
      : nextTheirs;
  const region: Region = {
    start: first?.baseStart ?? 0,
    end: first?.baseEnd ?? 0,
    ours: [],
    theirs: [],
  };
  for (;;) {
    const ours = oursHunks[cursor.ours];
    const theirs = theirsHunks[cursor.theirs];
    if (ours !== undefined && ours.baseStart <= region.end) {
      region.ours.push(ours);
      region.end = Math.max(region.end, ours.baseEnd);
      cursor.ours += 1;
    } else if (theirs !== undefined && theirs.baseStart <= region.end) {
      region.theirs.push(theirs);
      region.end = Math.max(region.end, theirs.baseEnd);
      cursor.theirs += 1;
    } else {
      return region;
    }
  }
};

const sameLines = (a: Lines, b: Lines): boolean =>
  a.length === b.length && a.every((line, index) => line === b[index]);

/*
 * The merged lines and the hunks that clashed. O(n*m) time and memory in the lines the sides changed
 * (hunksOf), O(lines) to sweep.
 */
export const mergeLines = (
  baseLines: Lines,
  oursLines: Lines,
  theirsLines: Lines,
): { lines: Array<string>; clashes: Array<TextHunk> } => {
  const oursHunks = hunksOf(baseLines, oursLines);
  const theirsHunks = hunksOf(baseLines, theirsLines);
  const lines: Array<string> = [];
  const clashes: Array<TextHunk> = [];
  const cursor = { ours: 0, theirs: 0 };
  // how far each side's lines have moved from the base's by the hunks before the region
  const shift = { ours: 0, theirs: 0 };
  let basePos = 0;
  while (cursor.ours < oursHunks.length || cursor.theirs < theirsHunks.length) {
    const region = nextRegion(oursHunks, theirsHunks, cursor);
    lines.push(...baseLines.slice(basePos, region.start));
    const oursGrowth = growth(region.ours);
    const theirsGrowth = growth(region.theirs);
    const oursText = oursLines.slice(
      region.start + shift.ours,
      region.end + shift.ours + oursGrowth,
    );
    const theirsText = theirsLines.slice(
      region.start + shift.theirs,
      region.end + shift.theirs + theirsGrowth,
    );
    shift.ours += oursGrowth;
    shift.theirs += theirsGrowth;
    if (region.theirs.length === 0) lines.push(...oursText);
    else if (region.ours.length === 0) lines.push(...theirsText);
    else {
      lines.push(...oursText);
      if (!sameLines(oursText, theirsText)) {
        clashes.push({
          baseLine: region.start + 1,
          ours: oursText.join('\n'),
          theirs: theirsText.join('\n'),
        });
      }
    }
    basePos = region.end;
  }
  lines.push(...baseLines.slice(basePos));
  return { lines, clashes };
};
