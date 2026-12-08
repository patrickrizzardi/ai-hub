import { WRITE_METER_BUCKETS } from '../../../shared/validation/LiveWork';

/*
 * A worktree's file writes per minute over the last WRITE_METER_BUCKETS minutes (LiveWork.ts
 * WorktreeLive.writesPerMinute). One bucket per wall-clock minute, so a bucket is the whole minute
 * and the last one is the minute now. Pure and immutable: O(WRITE_METER_BUCKETS) time and memory
 * per call.
 */

const MINUTE_MS = 60_000;

export interface WriteMeter {
  // the minute (ms since the epoch divided by a minute, floored) of the last bucket
  minute: number;
  // oldest first
  buckets: ReadonlyArray<number>;
}

const minuteOf = (now: number): number => Math.floor(now / MINUTE_MS);

export const newWriteMeter = (now: number): WriteMeter => ({
  minute: minuteOf(now),
  buckets: Array.from({ length: WRITE_METER_BUCKETS }, () => 0),
});

// The meter moved forward to the minute `now` is in: older buckets shift out, new minutes start at 0.
export const rolledTo = (meter: WriteMeter, now: number): WriteMeter => {
  const passed = Math.max(0, minuteOf(now) - meter.minute);
  if (passed === 0) return meter;
  const kept = meter.buckets.slice(Math.min(passed, WRITE_METER_BUCKETS));
  const padding = Array.from({ length: WRITE_METER_BUCKETS - kept.length }, () => 0);
  return { minute: meter.minute + passed, buckets: [...kept, ...padding] };
};

// `writes` files written at `now`, counted in the minute now is in.
export const withWrites = (meter: WriteMeter, writes: number, now: number): WriteMeter => {
  const rolled = rolledTo(meter, now);
  if (writes === 0) return rolled;
  const buckets = [...rolled.buckets];
  buckets[WRITE_METER_BUCKETS - 1] = (buckets[WRITE_METER_BUCKETS - 1] ?? 0) + writes;
  return { minute: rolled.minute, buckets };
};

// The ten numbers to publish, as of `now`.
export const bucketsAt = (meter: WriteMeter, now: number): Array<number> => [
  ...rolledTo(meter, now).buckets,
];
