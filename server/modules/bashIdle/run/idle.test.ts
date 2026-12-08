import { describe, expect, test } from 'bun:test';
import { createIdleTracker } from './idle';
import type { IdleSample } from './idle';

const SECOND = 1000;
const WINDOW_MS = 30 * SECOND;

// One poll every 5 s from t=0; each step is [cpuMs used in that poll, output bytes or null].
const idleAfter = (steps: Array<[number, number | null]>, selfWatching = false): number => {
  const tracker = createIdleTracker({ startMs: 0, cpuPercent: 1, windowMs: WINDOW_MS });
  let cpuMsTotal = 0;
  let idleMs = 0;
  steps.forEach(([cpuMs, outputBytes], index) => {
    cpuMsTotal += cpuMs;
    const sample: IdleSample = { nowMs: index * 5 * SECOND, cpuMsTotal, outputBytes };
    idleMs = tracker.observe(sample, selfWatching).idleMs;
  });
  return idleMs;
};

const quiet = (polls: number, outputBytes: number | null = 0): Array<[number, number | null]> =>
  Array.from({ length: polls }, () => [0, outputBytes]);

describe('the idle tracker', () => {
  // High tier (the rule that decides whether a call is returned). Bug caught: a call returned while
  // its command is busy (CPU hidden behind `| tail`, so output alone looked idle), or never
  // returned while it is stuck, or a boundary case (1% of a core, a quiet gap, output that grows
  // by one byte) judged the wrong way.
  test.each<[string, Array<[number, number | null]>, boolean, number]>([
    // 60 polls of 5 s = 295 s after the first sample
    ['nothing used and nothing written', quiet(60), false, 295 * SECOND],
    [
      'busy at 100% of a core with no output (a pipe into tail)',
      Array.from({ length: 60 }, () => [5 * SECOND, null]),
      false,
      0,
    ],
    // 1% of 5 s is 50 ms: at the limit counts as busy, just under does not
    ['exactly 1% of a core', Array.from({ length: 60 }, () => [50, null]), false, 0],
    ['just under 1% of a core', Array.from({ length: 60 }, () => [49, null]), false, 295 * SECOND],
    ['output grows by one byte on the last poll', [...quiet(59, 100), [0, 101]], false, 0],
    ['output that cannot be measured counts as no output', quiet(60, null), false, 295 * SECOND],
    [
      'a burst of work long ago, quiet since',
      [[0, 0], [5 * SECOND, 0], ...quiet(58)],
      false,
      260 * SECOND,
    ],
    ['a hub-wait in the tree watches for itself', quiet(60), true, 0],
  ])('%s', (_name, steps, selfWatching, expectedIdleMs) => {
    expect(idleAfter(steps, selfWatching)).toBe(expectedIdleMs);
  });

  // Bug caught: output that is already in the file when the watch starts counted as activity.
  test('the first look at the output sets the baseline and is not activity', () => {
    expect(idleAfter([[0, 5000], ...quiet(5, 5000)])).toBe(25 * SECOND);
  });
});
