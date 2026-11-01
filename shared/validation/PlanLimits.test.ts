import { expect, test } from 'bun:test';

import { planLimitsOf, sameWindows } from './PlanLimits';

const at = new Date('2026-11-01T07:00:00.000Z');
const resets = 1_793_534_400;
const resetsIso = new Date(resets * 1000).toISOString();

// Bug: the CLI's fraction shown as a percent (0.34 read as 0%), its Unix seconds read as
// milliseconds, a window the report leaves out shown as 0% instead of no limit, or a malformed
// report stored. Tier: High (a parser of what the CLI sends).
test.each([
  [
    'both windows, as a live run sent them',
    {
      status: 'allowed',
      unifiedWindows: {
        five_hour: { utilization: 0, resetsAt: resets, status: 'allowed' },
        seven_day: { utilization: 0.34, resetsAt: resets, status: 'allowed' },
      },
    },
    {
      fiveHour: { percent: 0, resetsAt: resetsIso },
      sevenDay: { percent: 34, resetsAt: resetsIso },
    },
  ],
  [
    'a window the report leaves out is no limit',
    { unifiedWindows: { seven_day: { utilization: 0.5, resetsAt: resets } } },
    { fiveHour: null, sevenDay: { percent: 50, resetsAt: resetsIso } },
  ],
  [
    'over the window is capped at 100, no reset time is null',
    { unifiedWindows: { five_hour: { utilization: 1.2 } } },
    { fiveHour: { percent: 100, resetsAt: null }, sevenDay: null },
  ],
  [
    'a malformed window is skipped, the other kept',
    { unifiedWindows: { five_hour: { utilization: 'high' }, seven_day: { utilization: 0.1 } } },
    { fiveHour: null, sevenDay: { percent: 10, resetsAt: null } },
  ],
])('planLimitsOf: %s', (_, info, windows) => {
  expect(planLimitsOf(info, at)).toEqual({ ...windows, measuredAt: at.toISOString() });
});

test.each([
  ['no unifiedWindows (an older CLI)', { status: 'allowed', rateLimitType: 'five_hour' }],
  ['neither window', { unifiedWindows: {} }],
  ['not an object', 'rate limited'],
])('planLimitsOf: %s is no report', (_, info) => {
  expect(planLimitsOf(info, at)).toBeNull();
});

// Bug: a report with the same figures counted as new (a write and a push on every API request),
// or a changed window counted as the same (the meter never moves). Tier: High (the change check).
test('sameWindows compares the figures, not the time they were read', () => {
  const first = planLimitsOf({ unifiedWindows: { seven_day: { utilization: 0.34 } } }, at);
  const later = planLimitsOf(
    { unifiedWindows: { seven_day: { utilization: 0.34 } } },
    new Date('2026-11-01T08:00:00.000Z'),
  );
  const moved = planLimitsOf({ unifiedWindows: { seven_day: { utilization: 0.35 } } }, at);
  if (first === null || later === null || moved === null) throw new Error('fixtures must parse');
  expect(sameWindows(first, later)).toBe(true);
  expect(sameWindows(first, moved)).toBe(false);
  expect(sameWindows(null, first)).toBe(false);
});
