import { expect, test } from 'bun:test';
import { bucketsAt, newWriteMeter, rolledTo, withWrites } from './writeMeter';

/*
 * The writes-per-minute meter. Medium tier: a wrong bucket shows the owner a wrong activity bar,
 * nothing more. The minute is the epoch's, so tests start from a minute boundary.
 */

const MINUTE = 60_000;
const START = 1_000 * MINUTE;

// Catches: a meter that is not ten buckets, or not zero before any write.
test('a new meter is ten empty buckets', () => {
  expect(bucketsAt(newWriteMeter(START), START)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

// Catches: writes counted in the wrong minute (the last bucket is the minute now) or lost across
// the minute turning.
test('writes land in the last bucket and shift left as minutes pass', () => {
  let meter = withWrites(newWriteMeter(START), 3, START + 5_000);
  meter = withWrites(meter, 2, START + 50_000);
  expect(bucketsAt(meter, START + 59_000)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);

  meter = withWrites(meter, 1, START + MINUTE + 1);
  expect(bucketsAt(meter, START + MINUTE + 1)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 5, 1]);
  expect(bucketsAt(meter, START + 3 * MINUTE)).toEqual([0, 0, 0, 0, 0, 0, 5, 1, 0, 0]);
});

// Catches: old minutes kept past ten, a long gap leaving stale buckets, a clock that went backwards
// shifting the meter.
test('ten minutes or more of silence empties the meter, and a clock going back changes nothing', () => {
  const meter = withWrites(newWriteMeter(START), 7, START);
  expect(bucketsAt(meter, START + 10 * MINUTE)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(bucketsAt(meter, START + 9 * MINUTE)[0]).toBe(7);
  expect(bucketsAt(meter, START - 5 * MINUTE)).toEqual(bucketsAt(meter, START));
});

// Catches: rolling a meter that has not crossed a minute returning a new object (the poll compares
// by identity to decide whether to publish).
test('rolling within the same minute returns the same meter', () => {
  const meter = newWriteMeter(START);
  expect(rolledTo(meter, START + 59_999)).toBe(meter);
  expect(rolledTo(meter, START + MINUTE)).not.toBe(meter);
});
