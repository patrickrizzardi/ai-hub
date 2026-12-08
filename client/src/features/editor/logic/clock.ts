/** Whole seconds from `at` to `now`, never negative. */
export const secondsSince = (at: string | number, now: number): number =>
  Math.max(0, Math.floor((now - (typeof at === 'number' ? at : Date.parse(at))) / 1_000));

/** A time of day as the Editor's feed lines show it: "14:02:41" with seconds, "14:02" without. */
export const clockTime = (epochMs: number, withSeconds = true): string =>
  new Date(epochMs).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hour12: false,
  });
