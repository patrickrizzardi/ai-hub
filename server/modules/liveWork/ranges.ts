/*
 * Line ranges in a base file, the math under the live work data's collisions (LiveWork.ts). A range
 * is [start, end], 1-based and inclusive, in the line numbers of the file as it is at the
 * merge-base. Pure: no files, no git.
 */

export type LineRange = [start: number, end: number];

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

// "@@ -12,3 +14 @@ context": a count that is left out is 1.
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// The hunk a unified diff header line names, or null when the line is not a hunk header.
export const parseHunkHeader = (line: string): Hunk | null => {
  const found = HUNK_HEADER.exec(line);
  if (found === null) return null;
  const [, oldStart = '', oldCount, newStart = '', newCount] = found;
  return {
    oldStart: Number(oldStart),
    oldCount: oldCount === undefined ? 1 : Number(oldCount),
    newStart: Number(newStart),
    newCount: newCount === undefined ? 1 : Number(newCount),
  };
};

/*
 * The base lines a hunk touches. A hunk that removes or changes lines touches
 * [oldStart, oldStart + oldCount - 1]. A pure insertion (oldCount 0) has no base line of its own:
 * git names the line it goes after as oldStart, so the range is that one line, [n, n], and [0, 0]
 * for an insertion at the top of the file.
 */
export const baseRangeOfHunk = ({ oldStart, oldCount }: Hunk): LineRange =>
  oldCount === 0 ? [oldStart, oldStart] : [oldStart, oldStart + oldCount - 1];

// Whether two ranges share a line.
export const rangesIntersect = (a: LineRange, b: LineRange): boolean =>
  a[0] <= b[1] && b[0] <= a[1];

/*
 * Sorted by start with overlapping ranges merged into one. Ranges that only touch (3-4 and 5-6) stay
 * apart: they share no line. O(n log n) time, O(n) memory.
 */
export const normalizeRanges = (ranges: ReadonlyArray<LineRange>): Array<LineRange> => {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<LineRange> = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && range[0] <= last[1]) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], range[1])];
    } else {
      merged.push(range);
    }
  }
  return merged;
};

/*
 * Whether any range of `a` shares a line with any range of `b`; both sorted and non-overlapping
 * (normalizeRanges). Two pointers: O(a + b) time, O(1) memory.
 */
export const anyRangeIntersects = (
  a: ReadonlyArray<LineRange>,
  b: ReadonlyArray<LineRange>,
): boolean => {
  let at = 0;
  let bt = 0;
  while (at < a.length && bt < b.length) {
    const left = a[at];
    const right = b[bt];
    if (left === undefined || right === undefined) break;
    if (rangesIntersect(left, right)) return true;
    if (left[1] < right[1]) at += 1;
    else bt += 1;
  }
  return false;
};
