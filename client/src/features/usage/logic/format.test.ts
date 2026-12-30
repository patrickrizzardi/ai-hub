import type { TaskStatus } from '@shared/validation/Board';
import type { UsageRange, WeekReport } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import {
  compareLabel,
  figureChange,
  formatChangeRatio,
  formatHours,
  formatMs,
  formatRate,
  formatSigned,
  formatTd,
  formatUsageSecs,
  formatTokensTenths,
  formatUsageTokens,
  formatUsd,
  formatWeekShare,
  runTime,
  tokensPerPercentOf,
  weekSharePercent,
  taskStatusChip,
  tileChange,
} from './format';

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
])(
  'High: formatUsageTokens(%p) is %s (bug: a count at a band\'s edge rounds into the wrong unit ("1000k" for 999,600, "10.00M"), or a million shows as thousands)',
  (count, shown) => {
    expect(formatUsageTokens(count)).toBe(shown);
  },
);

test.each<[number, string]>([
  [420, '420'],
  [999.4, '999'],
  [1_000, '1.0k'],
  [2_900, '2.9k'],
  [9_949, '9.9k'],
  [9_950, '10k'],
  [64_000, '64k'],
  [2_310_000, '2.31M'],
])(
  'High: formatTokensTenths(%p) is %s (bug: a Haiku call\'s 2,900 tokens showing as "3k", or 9,950 as "10.0k" beside the "10k" the band above gives)',
  (count, shown) => {
    expect(formatTokensTenths(count)).toBe(shown);
  },
);

test.each<[number, string]>([
  [0, '0s'],
  [59.4, '59s'],
  [59.6, '1m 0s'],
  [65, '1m 5s'],
  [599.6, '10m'],
  [3_569, '59m'],
  [3_570, '1h 0m'],
  [7_620, '2h 7m'],
])(
  'High: formatUsageSecs(%p) is %s (bug: a duration at a unit\'s edge reads "60m" or "1m 60s" instead of rolling over)',
  (secs, shown) => {
    expect(formatUsageSecs(secs)).toBe(shown);
  },
);

const reported: WeekReport = {
  percent: 10,
  tokens: 10_000_000,
  resetsAt: '2026-11-12T00:00:00.000Z',
  measuredAt: '2026-11-11T00:00:00.000Z',
};

test.each<[number, WeekReport | null, string | null]>([
  [5_000_000, null, null],
  [0, reported, '0%'],
  [50_000, reported, '≈ <0.1%'],
  [100_000, reported, '≈ 0.1%'],
  [9_940_000, reported, '≈ 9.9%'],
  [9_950_000, reported, '≈ 10%'],
  [99_940_000, reported, '≈ 100%'],
  [99_950_000, reported, '≈ 1.0 weeks'],
  [130_000_000, reported, '≈ 1.3 weeks'],
  [2_500_000, { ...reported, percent: 40 }, '≈ 10%'],
])(
  "High: formatWeekShare(%p) is %p (bug: a share shows with no week report (a guessed number read as fact), a tiny share reads as 0.0%%, a share past the whole week reads as a percent over 100, or the split is not the reported percent times the row's share of the week's tokens)",
  (tokens, week, shown) => {
    expect(formatWeekShare(tokens, week)).toBe(shown);
  },
);

test("High: row shares add up to the reported percent, and a 0% report has no tokens per 1% (bug: rows that make up the week's tokens do not add up to the reported percent (a share rounded, or divided by a pooled figure, before it is summed), and a 0% report divided by)", () => {
  const rows = [1_234_567, 3_000_001, 5_765_432];
  expect(rows.reduce((sum, tokens) => sum + tokens, 0)).toBe(reported.tokens);
  const total = rows.reduce((sum, tokens) => sum + (weekSharePercent(tokens, reported) ?? NaN), 0);
  expect(total).toBeCloseTo(reported.percent, 10);
  expect(tokensPerPercentOf(reported)).toBe(1_000_000);
  expect(tokensPerPercentOf({ ...reported, percent: 0 })).toBeNull();
  expect(weekSharePercent(5, null)).toBeNull();
});

test.each<[number, number | null, ReturnType<typeof tileChange>]>([
  [5, null, { kind: 'none' }],
  [5, 0, { kind: 'empty' }],
  [110, 100, { kind: 'change', text: '+10%' }],
  [90, 100, { kind: 'change', text: '−10%' }],
  [100, 100, { kind: 'change', text: '+0%' }],
])(
  'High: tileChange(%p, %p) (bug: a fall reads as a rise, a range compared with an empty one divides by zero, or all time claims a comparison)',
  (value, previous, change) => {
    expect(tileChange(value, previous)).toEqual(change);
  },
);

test.each<
  [number | null, number | null, boolean, 'points' | 'percent', ReturnType<typeof figureChange>]
>([
  [0.88, 0.89, true, 'points', { kind: 'change', text: '−1 pts' }],
  [0.56, 0.55, true, 'points', { kind: 'change', text: '+1 pts' }],
  [0.5, 0.5, true, 'points', { kind: 'change', text: '+0 pts' }],
  [0.8459, 0.8464, true, 'points', { kind: 'change', text: '+0 pts' }],
  [0.5, null, true, 'points', { kind: 'empty' }],
  [null, 0.5, true, 'points', { kind: 'empty' }],
  [0.5, 0.4, false, 'points', { kind: 'none' }],
  [1500, 1550, true, 'percent', { kind: 'change', text: '−3%' }],
  [1500, 0, true, 'percent', { kind: 'empty' }],
  [null, 1500, true, 'percent', { kind: 'empty' }],
])(
  "High: figureChange(%p, %p, earlier %p, %s) (bug: a rate's change reads in percent instead of points, a fall in a rate shows a plus, a rate with nothing to count in either range shows a change against nothing, or all time claims a comparison)",
  (value, previous, earlier, unit, change) => {
    expect(figureChange(value, previous, earlier, unit)).toEqual(change);
  },
);

test.each<[number, string]>([
  [0, '0%'],
  [0.042, '4.2%'],
  [0.0994, '9.9%'],
  [0.0999, '10%'],
  [0.1, '10%'],
  [0.884, '88%'],
  [1.2, '120%'],
])(
  'High: formatRate(%p) is %s (bug: a rate under 10%% loses its decimal ("4%%" for 4.2%%) or one just under 10 reads "10.0%%"; a time at 1 s reads "1000 ms")',
  (rate, shown) => {
    expect(formatRate(rate)).toBe(shown);
  },
);

test.each<[number, string]>([
  [640, '640 ms'],
  [999.4, '999 ms'],
  [999.6, '1.0 s'],
  [1000, '1.0 s'],
  [1540, '1.5 s'],
  [9_940, '9.9 s'],
  [9_960, '10 s'],
  [12_400, '12 s'],
])('formatMs(%p) is %s', (ms, shown) => {
  expect(formatMs(ms)).toBe(shown);
});

test.each<[number, string]>([
  [0, '0 ms'],
  [420, '420 ms'],
  [1_540, '1.5 s'],
  [59_400, '59 s'],
  [59_600, '1m 0s'],
  [65_000, '1m 5s'],
  [844_000, '14m'],
  [7_620_000, '2h 7m'],
])(
  'High: formatTd(%p) is %s (bug: a call or run time reads "60 s" at the edge of a minute, stays in seconds past it ("70 s", "300 s"), or an hour-long run reads in minutes)',
  (ms, shown) => {
    expect(formatTd(ms)).toBe(shown);
  },
);

test.each<[number, string]>([
  [0, '$0.000'],
  [0.004, '$0.004'],
  [0.0996, '$0.100'],
  [0.9996, '$1.00'],
  [1, '$1.00'],
  [12.346, '$12.35'],
])(
  'High: formatUsd(%p) is %s (bug: an estimate under a cent reads "$0.00" and looks free, or one just under a dollar reads "$1.000")',
  (dollars, shown) => {
    expect(formatUsd(dollars)).toBe(shown);
  },
);

const rangeOf = (name: UsageRange['name'], previousTo: string | null): UsageRange => ({
  name,
  from: null,
  to: '2026-11-13T15:00:00.000Z',
  previous: previousTo === null ? null : { from: '2026-11-02T00:00:00.000Z', to: previousTo },
});

test.each<[UsageRange, string, string]>([
  [rangeOf('today', '2026-11-12T15:00:00.000Z'), 'UTC', 'yesterday to 15:00'],
  [rangeOf('week', '2026-11-06T15:00:00.000Z'), 'UTC', 'last week to Fri 15:00'],
  [rangeOf('week', '2026-11-06T15:00:00.000Z'), 'America/New_York', 'last week to Fri 10:00'],
  [rangeOf('last', '2026-11-09T00:00:00.000Z'), 'UTC', 'the week before'],
  [rangeOf('all', null), 'UTC', ''],
])(
  "High: compareLabel(%p, %s) is %p (bug: the tiles say what they compare with in the server's zone, or name a comparison for all time)",
  (range, zone, shown) => {
    expect(compareLabel(range, zone)).toBe(shown);
  },
);

test.each<[string, string, string]>([
  ['2026-11-13T09:05:00.000Z', 'UTC', 'Today 09:05'],
  ['2026-11-12T23:30:00.000Z', 'UTC', 'Yesterday 23:30'],
  ['2026-11-13T03:30:00.000Z', 'America/New_York', 'Yesterday 22:30'],
  ['2026-11-04T09:00:00.000Z', 'UTC', 'Wed 4 Nov 09:00'],
])(
  "High: runTime(%s, %s) is %s (bug: a run late yesterday in the user's zone reads as today because the day was taken in UTC)",
  (iso, zone, shown) => {
    expect(runTime(iso, zone, Date.parse('2026-11-13T15:00:00.000Z'))).toBe(shown);
  },
);

test('High: runTime says Yesterday across the clock change that shortens a day (bug: "Yesterday" taken as 24 hours before now is the wrong calendar day in the hour after a clock change (the day that went forward is 23 hours long), so a run the day before reads as a date)', () => {
  const now = Date.parse('2026-03-29T23:30:00.000Z');
  expect(runTime('2026-03-29T12:00:00.000Z', 'Europe/London', now)).toBe('Yesterday 13:00');
  expect(runTime('2026-03-28T12:00:00.000Z', 'Europe/London', now)).toBe('Sat 28 Mar 12:00');
});

test.each<[TaskStatus, 'lead' | 'owner' | null, string]>([
  ['done', null, 'Done'],
  ['needsReview', null, 'In review'],
  ['inReview', null, 'In review'],
  ['blocked', 'owner', 'Needs you'],
  ['blocked', 'lead', 'Blocked'],
  ['inProgress', null, 'In progress'],
  ['backlog', null, 'Backlog'],
  ['cancelled', null, 'Cancelled'],
])(
  'High: taskStatusChip(%s, %p) is %s (bug: a card waiting on the owner shows as plain Blocked, or a card in either review status shows its raw board name (UsageStats.ts, TaskUsageRow))',
  (status, blockedBy, label) => {
    expect(taskStatusChip(status, blockedBy).label).toBe(label);
  },
);

test.each<[number, string]>([
  [3, '+3'],
  [-2, '−2'],
  [0, '0'],
  [0.4, '0'],
  [-0.4, '0'],
  [2.6, '+3'],
])(
  'High: formatSigned(%p) is %s (bug: a fall reads with a hyphen, a change of 0 shows a sign, or one that rounds to 0 shows "-0")',
  (change, shown) => {
    expect(formatSigned(change)).toBe(shown);
  },
);

test.each<[number, string]>([
  [0.12, '+12%'],
  [-0.08, '−8%'],
  [0, '+0%'],
  [0.004, '+0%'],
  [-1, '−100%'],
  [10.15, '+1015%'],
])(
  'High: formatChangeRatio(%p) is %s (bug: a change shows as a fraction ("0.12"), a fall carries a hyphen, or a rise under half a percent reads as a fall)',
  (ratio, shown) => {
    expect(formatChangeRatio(ratio)).toBe(shown);
  },
);

test.each<[number, string]>([
  [0, '0.0h'],
  [1_440, '0.4h'],
  [11_520, '3.2h'],
  [35_800, '9.9h'],
  [35_820, '10h'],
  [43_200, '12h'],
])(
  'High: formatHours(%p) is %s (bug: agent time at the edge of ten hours rounds up to "10.0h", or whole hours keep a decimal)',
  (secs, shown) => {
    expect(formatHours(secs)).toBe(shown);
  },
);
