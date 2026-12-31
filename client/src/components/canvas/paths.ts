import type { Point } from './routing';
import { cleanPath, segmentsOf } from './routing';

const r1 = (n: number): number => Math.round(n * 10) / 10;

const CHIP_MINIMUM_LAST_SEGMENT_LENGTH = 30;
const MIDDLE_OF_SEGMENT = 0.5;

const manhattan = (a: Point, b: Point): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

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

export const chipPoint = (pts: ReadonlyArray<Point>, frac: number): { x: number; y: number } => {
  const segments = segmentsOf(pts);
  const last = segments.at(-1);
  if (last === undefined) {
    return { x: 0, y: 0 };
  }
  let [a, b] = last;
  let at = frac;
  if (manhattan(a, b) < CHIP_MINIMUM_LAST_SEGMENT_LENGTH) {
    const longest = segments.reduce((best, s) => (manhattan(...s) > manhattan(...best) ? s : best));
    [a, b] = longest;
    at = MIDDLE_OF_SEGMENT;
  }
  return { x: a[0] + (b[0] - a[0]) * at, y: a[1] + (b[1] - a[1]) * at };
};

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
