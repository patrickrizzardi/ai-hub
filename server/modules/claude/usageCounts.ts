import { counters } from './usage';
import type { Counts } from './usage';

// Arithmetic on the counters of a usage row, for the recompute tool (usageRecompute.ts).

export type Totals = Pick<
  Counts,
  'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreationTokens' | 'costMicros'
>;

export const zero = (): Counts => Object.fromEntries(counters.map((c) => [c, 0])) as Counts;

export const plus = (a: Counts, b: Counts): Counts => {
  const sum = zero();
  for (const c of counters) sum[c] = a[c] + b[c];
  return sum;
};

export const minus = (a: Counts, b: Counts): Counts => {
  const diff = zero();
  for (const c of counters) diff[c] = a[c] - b[c];
  return diff;
};

export const atMost = (a: Counts, b: Counts): boolean => counters.every((c) => a[c] <= b[c]);

export const pick = (row: Counts): Counts =>
  Object.fromEntries(counters.map((c) => [c, row[c]])) as Counts;

// Equal in every counter, the cost allowed to differ by the micro that rounding a running total
// leaves.
export const sameCounts = (a: Counts, b: Counts): boolean =>
  counters.every((c) => (c === 'costMicros' ? Math.abs(a[c] - b[c]) <= 1 : a[c] === b[c]));

// Equal in every counter but the cost.
export const sameTokens = (a: Counts, b: Counts): boolean =>
  counters.every((c) => c === 'costMicros' || a[c] === b[c]);

export const totalsOf = (rows: Iterable<Totals>): Totals => {
  const sum = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costMicros: 0,
  };
  for (const row of rows) {
    for (const c of Object.keys(sum) as Array<keyof Totals>) sum[c] += row[c];
  }
  return sum;
};
