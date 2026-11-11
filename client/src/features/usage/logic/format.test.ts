import type { TaskStatus } from '@shared/validation/Board';
import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { UsageRange } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import {
  compareLabel,
  formatUsageSecs,
  formatUsageTokens,
  formatWeekShare,
  runTime,
  taskStatusChip,
  tileChange,
} from './format';

// Bug: a count at a band's edge rounds into the wrong unit ("1000k" for 999,600, "10.00M"), or a
// million shows as thousands. Tier: High (formatter).
test.each<[number, string]>([
  [0, '0'],
  [612, '612'],
  [999.4, '999'],
  [999.5, '1k'],
  [48_000, '48k'],
  [999_499, '999k'],
  [999_500, '1.00M'],
  [2_310_000, '2.31M'],
  [9_994_999, '9.99M'],
  [9_995_000, '10.0M'],
  [12_400_000, '12.4M'],
])('formatUsageTokens(%p) is %s', (count, shown) => {
  expect(formatUsageTokens(count)).toBe(shown);
});

// Bug: a duration at a unit's edge reads "60m" or "1m 60s" instead of rolling over. Tier: High (formatter).
test.each<[number, string]>([
  [0, '0s'],
  [59.4, '59s'],
  [59.6, '1m 0s'],
  [65, '1m 5s'],
  [599.6, '10m'],
  [3_569, '59m'],
  [3_570, '1h 0m'],
  [7_620, '2h 7m'],
])('formatUsageSecs(%p) is %s', (secs, shown) => {
  expect(formatUsageSecs(secs)).toBe(shown);
});

const calibrated: TokensPerPercent = {
  state: 'calibrated',
  tokensPer1: 1_000_000,
  spread: 200_000,
  reports: 6,
  needed: 5,
};
const learning: TokensPerPercent = {
  state: 'learning',
  tokensPer1: null,
  spread: null,
  reports: 2,
  needed: 5,
};

// Bug: a share shows while the estimate is still learning (a guessed number read as fact), a tiny
// share reads as 0.0%, a share past the whole week reads as a percent over 100, or an estimate of
// zero tokens per 1% turns every share into infinity or a vanished one. Tier: High
// (formatter).
test.each<[number, TokensPerPercent | null, string | null]>([
  [5_000_000, learning, null],
  [5_000_000, null, null],
  [5_000_000, { ...calibrated, tokensPer1: 0 }, null],
  [0, calibrated, '0%'],
  [50_000, calibrated, '≈ <0.1%'],
  [100_000, calibrated, '≈ 0.1%'],
  [9_940_000, calibrated, '≈ 9.9%'],
  [9_950_000, calibrated, '≈ 10%'],
  [99_940_000, calibrated, '≈ 100%'],
  [99_950_000, calibrated, '≈ 1.0 weeks'],
  [130_000_000, calibrated, '≈ 1.3 weeks'],
])('formatWeekShare(%p) is %p', (tokens, per, shown) => {
  expect(formatWeekShare(tokens, per)).toBe(shown);
});

// Bug: a fall reads as a rise, a range compared with an empty one divides by zero, or all time
// claims a comparison. Tier: High (formatter).
test.each<[number, number | null, ReturnType<typeof tileChange>]>([
  [5, null, { kind: 'none' }],
  [5, 0, { kind: 'empty' }],
  [110, 100, { kind: 'change', text: '+10%' }],
  [90, 100, { kind: 'change', text: '−10%' }],
  [100, 100, { kind: 'change', text: '+0%' }],
])('tileChange(%p, %p)', (value, previous, change) => {
  expect(tileChange(value, previous)).toEqual(change);
});

const rangeOf = (name: UsageRange['name'], previousTo: string | null): UsageRange => ({
  name,
  from: null,
  to: '2026-11-13T15:00:00.000Z',
  previous: previousTo === null ? null : { from: '2026-11-02T00:00:00.000Z', to: previousTo },
});

// Bug: the tiles say what they compare with in the server's zone, or name a comparison for all
// time. Tier: High (formatter).
test.each<[UsageRange, string, string]>([
  [rangeOf('today', '2026-11-12T15:00:00.000Z'), 'UTC', 'yesterday to 15:00'],
  [rangeOf('week', '2026-11-06T15:00:00.000Z'), 'UTC', 'last week to Fri 15:00'],
  [rangeOf('week', '2026-11-06T15:00:00.000Z'), 'America/New_York', 'last week to Fri 10:00'],
  [rangeOf('last', '2026-11-09T00:00:00.000Z'), 'UTC', 'the week before'],
  [rangeOf('all', null), 'UTC', ''],
])('compareLabel(%p, %s) is %p', (range, zone, shown) => {
  expect(compareLabel(range, zone)).toBe(shown);
});

// Bug: a run late yesterday in the user's zone reads as today because the day was taken in UTC.
// Tier: High (formatter).
test.each<[string, string, string]>([
  ['2026-11-13T09:05:00.000Z', 'UTC', 'Today 09:05'],
  ['2026-11-12T23:30:00.000Z', 'UTC', 'Yesterday 23:30'],
  ['2026-11-13T03:30:00.000Z', 'America/New_York', 'Yesterday 22:30'],
  ['2026-11-04T09:00:00.000Z', 'UTC', 'Wed 4 Nov 09:00'],
])('runTime(%s, %s) is %s', (iso, zone, shown) => {
  expect(runTime(iso, zone, Date.parse('2026-11-13T15:00:00.000Z'))).toBe(shown);
});

// Bug: a card waiting on the owner shows as plain Blocked, or a card in either review status shows
// its raw board name (UsageStats.ts, TaskUsageRow). Tier: High (the plan names this mapping).
test.each<[TaskStatus, 'lead' | 'patrick' | null, string]>([
  ['done', null, 'Done'],
  ['needsReview', null, 'In review'],
  ['inReview', null, 'In review'],
  ['blocked', 'patrick', 'Needs you'],
  ['blocked', 'lead', 'Blocked'],
  ['inProgress', null, 'In progress'],
  ['backlog', null, 'Backlog'],
  ['cancelled', null, 'Cancelled'],
])('taskStatusChip(%s, %p) is %s', (status, blockedBy, label) => {
  expect(taskStatusChip(status, blockedBy).label).toBe(label);
});
