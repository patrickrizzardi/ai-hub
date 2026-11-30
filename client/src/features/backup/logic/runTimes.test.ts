import { expect, test } from 'bun:test';

import { formatRunDuration, nextRunAfter } from './runTimes';

// Bug: the banner prints a wrong duration ("5m 62s", "5:02" for the "5m 2s" the design shows) or
// names the wrong day for the next run (today's time when it has passed, or a run already started).
// Tier: High (pure formatters whose output is the one thing the banner tells the admin about timing).
test.each([
  [0, '0m 0s'],
  [4_900, '0m 4s'],
  [59_999, '0m 59s'],
  [60_000, '1m 0s'],
  [302_000, '5m 2s'],
  [3_725_000, '62m 5s'],
  [-5, '0m 0s'],
])('a run of %i ms reads %s', (ms, text) => {
  expect(formatRunDuration(ms)).toBe(text);
});

test.each([
  ['2026-11-30T03:00:00.000Z', '03:00', '2026-12-01T03:00:00.000Z'], // started on the dot: tomorrow
  ['2026-11-30T03:05:12.000Z', '03:00', '2026-12-01T03:00:00.000Z'],
  ['2026-11-30T02:50:00.000Z', '03:00', '2026-11-30T03:00:00.000Z'], // before today's time: today
  ['2026-12-31T23:59:59.000Z', '00:00', '2027-01-01T00:00:00.000Z'], // year turns
  ['2026-02-28T05:00:00.000Z', '03:00', '2026-03-01T03:00:00.000Z'], // month turns
])('a run that started %s with run time %s is followed by %s', (started, runTime, next) => {
  expect(nextRunAfter(new Date(started), runTime).toISOString()).toBe(next);
});
