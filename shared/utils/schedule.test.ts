import { expect, test } from 'bun:test';

import { cronProblem, nextDue } from './schedule';
import type { Schedule } from './schedule';

/*
 * nextDue: the one function that says when a scheduled job runs, on the server's sweep and in the
 * picker. Tier: High (pure logic; a wrong time runs an agent at the wrong moment, or never).
 * Bugs caught, per group below: a day-of-month the month lacks never firing, a time the clock skips
 * or repeats firing zero or two times, a zone offset applied the wrong way round, an every-N-hours
 * job drifting or firing before its start, a once job firing twice, and a cron expression read in
 * UTC instead of the job's zone.
 */

const next = (schedule: Schedule, timeZone: string, after: string): string | null =>
  nextDue(schedule, timeZone, new Date(after))?.toISOString() ?? null;

interface Case {
  name: string;
  schedule: Schedule;
  zone: string;
  after: string;
  expected: string | null;
}

const cases: Array<Case> = [
  // once
  {
    name: 'once: the instant, when it is ahead',
    schedule: { kind: 'once', at: '2026-12-01T09:00:00.000Z' },
    zone: 'UTC',
    after: '2026-11-30T09:00:00.000Z',
    expected: '2026-12-01T09:00:00.000Z',
  },
  {
    name: 'once: null at the instant itself (strictly after)',
    schedule: { kind: 'once', at: '2026-12-01T09:00:00.000Z' },
    zone: 'UTC',
    after: '2026-12-01T09:00:00.000Z',
    expected: null,
  },
  // hourly
  {
    name: 'hourly: the next :15 in the same hour',
    schedule: { kind: 'hourly', minute: 15 },
    zone: 'UTC',
    after: '2026-11-30T10:10:00.000Z',
    expected: '2026-11-30T10:15:00.000Z',
  },
  {
    name: 'hourly: at the minute itself goes to the next hour',
    schedule: { kind: 'hourly', minute: 15 },
    zone: 'UTC',
    after: '2026-11-30T10:15:00.000Z',
    expected: '2026-11-30T11:15:00.000Z',
  },
  {
    name: 'hourly: minute 0 rolls over midnight',
    schedule: { kind: 'hourly', minute: 0 },
    zone: 'UTC',
    after: '2026-11-30T23:30:00.000Z',
    expected: '2026-12-01T00:00:00.000Z',
  },
  {
    name: 'hourly: a half-hour zone (Kolkata, +5:30) reads the minute by its own clock',
    schedule: { kind: 'hourly', minute: 15 },
    zone: 'Asia/Kolkata',
    after: '2026-11-30T10:10:00.000Z',
    expected: '2026-11-30T10:45:00.000Z',
  },
  // every N hours
  {
    name: 'everyNHours: before the start, the start',
    schedule: { kind: 'everyNHours', hours: 4, startAt: '2026-11-30T10:00:00.000Z' },
    zone: 'UTC',
    after: '2026-11-30T08:00:00.000Z',
    expected: '2026-11-30T10:00:00.000Z',
  },
  {
    name: 'everyNHours: at a slot goes to the next slot',
    schedule: { kind: 'everyNHours', hours: 4, startAt: '2026-11-30T10:00:00.000Z' },
    zone: 'UTC',
    after: '2026-11-30T14:00:00.000Z',
    expected: '2026-11-30T18:00:00.000Z',
  },
  {
    name: 'everyNHours: many slots later, still on the grid (no drift)',
    schedule: { kind: 'everyNHours', hours: 5, startAt: '2026-11-30T10:00:00.000Z' },
    zone: 'America/New_York',
    after: '2027-03-20T01:00:00.000Z',
    expected: '2027-03-20T05:00:00.000Z',
  },
  // daily, DST
  {
    name: 'daily: later today',
    schedule: { kind: 'daily', time: '09:00' },
    zone: 'Europe/London',
    after: '2026-11-30T08:00:00.000Z',
    expected: '2026-11-30T09:00:00.000Z',
  },
  {
    name: 'daily: summer offset (London +1 in July)',
    schedule: { kind: 'daily', time: '09:00' },
    zone: 'Europe/London',
    after: '2026-07-01T00:00:00.000Z',
    expected: '2026-07-01T08:00:00.000Z',
  },
  {
    name: 'daily: a time the clock skips runs once, after the gap (02:30 on 8 March, New York)',
    schedule: { kind: 'daily', time: '02:30' },
    zone: 'America/New_York',
    after: '2026-03-07T12:00:00.000Z',
    expected: '2026-03-08T07:30:00.000Z',
  },
  {
    name: 'daily: a repeated time runs at its first pass (01:30 on 1 November, New York)',
    schedule: { kind: 'daily', time: '01:30' },
    zone: 'America/New_York',
    after: '2026-10-31T12:00:00.000Z',
    expected: '2026-11-01T05:30:00.000Z',
  },
  {
    name: 'daily: and not again at the second pass the same night',
    schedule: { kind: 'daily', time: '01:30' },
    zone: 'America/New_York',
    after: '2026-11-01T05:40:00.000Z',
    expected: '2026-11-02T06:30:00.000Z',
  },
  // weekly
  {
    name: 'weekly: at the due instant, next Monday',
    schedule: { kind: 'weekly', time: '09:00', weekdays: [1] },
    zone: 'UTC',
    after: '2026-11-30T09:00:00.000Z',
    expected: '2026-12-07T09:00:00.000Z',
  },
  {
    name: 'weekly: the nearest chosen day (Sunday 0 and Wednesday 3, from Monday)',
    schedule: { kind: 'weekly', time: '09:00', weekdays: [0, 3] },
    zone: 'UTC',
    after: '2026-11-30T10:00:00.000Z',
    expected: '2026-12-02T09:00:00.000Z',
  },
  {
    name: 'weekly: the weekday is the zone’s, not UTC’s (Tokyo Tuesday 08:00 is Monday 23:00 UTC)',
    schedule: { kind: 'weekly', time: '08:00', weekdays: [2] },
    zone: 'Asia/Tokyo',
    after: '2026-11-30T00:00:00.000Z',
    expected: '2026-11-30T23:00:00.000Z',
  },
  // monthly
  {
    name: 'monthly: day 15',
    schedule: { kind: 'monthly', time: '09:00', dayOfMonth: 15 },
    zone: 'UTC',
    after: '2026-11-30T09:00:00.000Z',
    expected: '2026-12-15T09:00:00.000Z',
  },
  {
    name: 'monthly: the 31st in a 30-day month runs on the 30th',
    schedule: { kind: 'monthly', time: '09:00', dayOfMonth: 31 },
    zone: 'UTC',
    after: '2026-04-01T00:00:00.000Z',
    expected: '2026-04-30T09:00:00.000Z',
  },
  {
    name: 'monthly: the 30th in February runs on the 28th',
    schedule: { kind: 'monthly', time: '09:00', dayOfMonth: 30 },
    zone: 'UTC',
    after: '2026-02-01T00:00:00.000Z',
    expected: '2026-02-28T09:00:00.000Z',
  },
  {
    name: 'monthly: the 29th in a leap February stays the 29th',
    schedule: { kind: 'monthly', time: '09:00', dayOfMonth: 29 },
    zone: 'UTC',
    after: '2028-02-01T00:00:00.000Z',
    expected: '2028-02-29T09:00:00.000Z',
  },
  {
    name: 'monthly: last day, from the last day after the time, goes to next month’s last day',
    schedule: { kind: 'monthly', time: '09:00', dayOfMonth: 'last' },
    zone: 'UTC',
    after: '2026-11-30T09:00:00.000Z',
    expected: '2026-12-31T09:00:00.000Z',
  },
  {
    name: 'monthly: across the year end',
    schedule: { kind: 'monthly', time: '09:00', dayOfMonth: 1 },
    zone: 'UTC',
    after: '2026-12-15T00:00:00.000Z',
    expected: '2027-01-01T09:00:00.000Z',
  },
  // cron
  {
    name: 'cron: read in the job’s zone (09:00 in London in July is 08:00 UTC)',
    schedule: { kind: 'cron', expression: '0 9 * * *' },
    zone: 'Europe/London',
    after: '2026-07-01T00:00:00.000Z',
    expected: '2026-07-01T08:00:00.000Z',
  },
  {
    name: 'cron: day-of-month and day-of-week both given means either (the 1st, or any Monday)',
    schedule: { kind: 'cron', expression: '0 1 1 * 1' },
    zone: 'UTC',
    after: '2026-11-30T00:00:00.000Z',
    expected: '2026-11-30T01:00:00.000Z',
  },
  {
    name: 'cron: a 31st skips the 30-day month, as cron does',
    schedule: { kind: 'cron', expression: '0 1 31 * *' },
    zone: 'Europe/London',
    after: '2026-04-01T12:00:00.000Z',
    expected: '2026-05-31T00:00:00.000Z',
  },
];

test.each(cases)('$name', ({ schedule, zone, after, expected }) => {
  expect(next(schedule, zone, after)).toBe(expected);
});

// Bug: a preview or the sweep walking forward from a due time landing on the same time again, which
// would run a job twice in a row. Each answer is strictly after its input, for every kind.
test.each<Schedule>([
  { kind: 'hourly', minute: 0 },
  { kind: 'everyNHours', hours: 1, startAt: '2026-11-30T00:00:00.000Z' },
  { kind: 'daily', time: '00:00' },
  { kind: 'weekly', time: '00:00', weekdays: [0, 1, 2, 3, 4, 5, 6] },
  { kind: 'monthly', time: '00:00', dayOfMonth: 'last' },
  { kind: 'cron', expression: '* * * * *' },
])('%j steps strictly forward, through a daylight saving change', (schedule) => {
  let after = new Date('2026-03-07T00:00:00.000Z');
  for (let step = 0; step < 6; step += 1) {
    const found = nextDue(schedule, 'America/New_York', after);
    expect(found).not.toBeNull();
    expect(found?.getTime()).toBeGreaterThan(after.getTime());
    after = found ?? after;
  }
});

// Bug: a cron expression the picker accepts and the server then refuses (or the reverse).
test.each<[string, string | null]>([
  ['0 9 * * 1-5', null],
  ['*/15 * * * *', null],
  ['0 9 * * MON', null],
  ['0 9 * *', 'Use five fields: minute, hour, day of month, month, day of week'],
  ['0 0 9 * * *', 'Use five fields: minute, hour, day of month, month, day of week'],
  ['', 'Use five fields: minute, hour, day of month, month, day of week'],
  ['99 * * * *', 'Invalid value for minute: 99'],
])('cronProblem(%j)', (expression, problem) => {
  expect(cronProblem(expression)).toBe(problem);
});
