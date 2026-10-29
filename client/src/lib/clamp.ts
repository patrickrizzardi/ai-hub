/** Holds `value` between `min` and `max`, inclusive. */
export const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);
