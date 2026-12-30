/** Whole seconds from `at` to `now`, never negative. */
export const secondsSince = (at: string | number, now: number): number =>
  Math.max(0, Math.floor((now - (typeof at === 'number' ? at : Date.parse(at))) / 1_000));
