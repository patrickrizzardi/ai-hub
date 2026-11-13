import { expect, test } from 'bun:test';

import { weeklyWindowStartMs } from './weeklyWindow';

const at = (iso: string): number => Date.parse(iso);

// Bug: after the weekly reset a page left open (or a report not yet refreshed) puts a moment in last
// week's window, so figures built from the window disagree with the server's. Tier: High (the
// window rule every weekly figure is placed by).
test.each<[string, string | null, string, string]>([
  [
    'the window the reset closes',
    '2026-11-16T00:00:00.000Z',
    '2026-11-12T02:00:00.000Z',
    '2026-11-09T00:00:00.000Z',
  ],
  [
    'a reset that has passed rolls forward a week',
    '2026-11-09T09:00:00.000Z',
    '2026-11-09T12:00:00.000Z',
    '2026-11-09T09:00:00.000Z',
  ],
  [
    'a reset passed by weeks rolls forward by whole weeks',
    '2026-11-02T09:00:00.000Z',
    '2026-11-20T00:00:00.000Z',
    '2026-11-16T09:00:00.000Z',
  ],
  [
    'a reset more than a week ahead rolls back',
    '2026-11-30T00:00:00.000Z',
    '2026-11-12T02:00:00.000Z',
    '2026-11-09T00:00:00.000Z',
  ],
  [
    'the instant of a reset opens the new window',
    '2026-11-09T00:00:00.000Z',
    '2026-11-09T00:00:00.000Z',
    '2026-11-09T00:00:00.000Z',
  ],
  [
    'no reset reported is the last 7 days',
    null,
    '2026-11-12T02:00:00.000Z',
    '2026-11-05T02:00:00.000Z',
  ],
])('%s', (_name, reset, now, start) => {
  expect(weeklyWindowStartMs(reset === null ? null : at(reset), at(now))).toBe(at(start));
});
