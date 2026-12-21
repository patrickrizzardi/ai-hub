/*
 * Which rows of a long chat are in the page. A session's chat can run to thousands of rows, so the
 * stream keeps only the rows at the reader's place and a few either side in the DOM, and stands
 * in for the rest with two empty blocks of the height they would take.
 */

/** The most rows in the page at once, wherever the reader is in the chat. */
export const maxMountedRows = 120;

/** Rows kept beyond each edge of the view, so a scroll shows rows that are already drawn. */
export const overscanRows = 12;

/**
 * A side of the window already in the page is left alone while it keeps at least this many rows
 * beyond the view (and no more than twice the overscan), so a row is not taken out and put back
 * for a change of a few pixels, and rows load in batches of a few instead of one at a time.
 */
const keepRows = overscanRows / 2;

/** A run of rows: `start` is the first in the page, `end` one past the last. */
export interface RowRange {
  readonly start: number;
  readonly end: number;
}

export const sameRange = (a: RowRange, b: RowRange): boolean =>
  a.start === b.start && a.end === b.end;

/** The rows in view: from `first` to `last`, both counted. */
const rowsInView = (
  sizes: ReadonlyArray<number>,
  top: number,
  viewport: number,
): { first: number; last: number } => {
  const count = sizes.length;
  const edge = Math.max(0, top);
  const bottom = edge + Math.max(0, viewport);
  let y = 0;
  let first = -1;
  let last = count - 1;
  for (const [index, size] of sizes.entries()) {
    if (first === -1 && y + size > edge) {
      first = index;
    }
    if (y >= bottom && first !== -1) {
      last = Math.max(first, index - 1);
      break;
    }
    y += size;
  }
  // scrolled past the last row: the last one stands for the view
  return { first: first === -1 ? count - 1 : first, last };
};

/**
 * The rows to keep for a view `viewport` tall whose top edge is `top` down the rows, given each
 * row's height (measured where a row has been drawn, estimated where not). The rows in view, plus
 * `overscanRows` either side, but never more than `maxMountedRows`: when the view alone holds more
 * than that, the rows from its top edge down are kept. `held` is the window already in the page;
 * a side of it that still reaches `keepRows` to twice `overscanRows` past the view stays as it is.
 */
export const windowRange = (
  sizes: ReadonlyArray<number>,
  top: number,
  viewport: number,
  held?: RowRange,
): RowRange => {
  const count = sizes.length;
  if (count === 0) {
    return { start: 0, end: 0 };
  }
  const { first, last } = rowsInView(sizes, top, viewport);
  const visible = last - first + 1;
  if (visible >= maxMountedRows) {
    return { start: first, end: first + maxMountedRows };
  }
  const spare = Math.min(overscanRows, Math.floor((maxMountedRows - visible) / 2));
  const fresh = { start: Math.max(0, first - spare), end: Math.min(count, last + 1 + spare) };
  if (held === undefined || held.end > count) {
    return fresh;
  }
  const above = first - held.start;
  const below = held.end - (last + 1);
  // a side at the end of the chat has nothing further to reach, so it needs no margin
  const keepAbove = above <= 2 * overscanRows && (above >= keepRows || held.start === 0);
  const keepBelow = below <= 2 * overscanRows && (below >= keepRows || held.end === count);
  const range = {
    start: keepAbove ? held.start : fresh.start,
    end: keepBelow ? held.end : fresh.end,
  };
  return range.end - range.start <= maxMountedRows ? range : fresh;
};

/** The total height of the rows in `[from, to)`. */
export const heightBetween = (sizes: ReadonlyArray<number>, from: number, to: number): number => {
  let total = 0;
  for (let index = from; index < to; index += 1) {
    total += sizes[index] ?? 0;
  }
  return total;
};

export const sizesOf = (
  keys: ReadonlyArray<string>,
  estimate: (index: number) => number,
  measured: ReadonlyMap<string, number>,
  guessed: Map<string, number>,
): Array<number> =>
  keys.map((key, index) => {
    const known = measured.get(key) ?? guessed.get(key);
    if (known !== undefined) {
      return known;
    }
    const guess = estimate(index);
    guessed.set(key, guess);
    return guess;
  });
