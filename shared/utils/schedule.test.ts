import { expect, test } from 'bun:test';
import fc from 'fast-check';

import { assertProperty } from './assertProperty';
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
  // daily, DST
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
  // hourly, a 30-minute clock change
  {
    name: 'High: hourly on the hour landed on the half hour when Lord Howe’s clocks fell back 30 minutes',
    schedule: { kind: 'hourly', minute: 0 },
    zone: 'Australia/Lord_Howe',
    after: new Date(1775311260000).toISOString(),
    expected: '2026-04-04T15:30:00.000Z',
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

const zoneNames = [
  'UTC',
  'America/New_York',
  'Europe/London',
  'Asia/Kolkata',
  'Asia/Tokyo',
  'Australia/Lord_Howe',
  'Pacific/Auckland',
] as const;
const zone = fc.constantFrom(...zoneNames);

const FIRST_INSTANT = Date.UTC(2025, 0, 1);
const LAST_INSTANT = Date.UTC(2029, 0, 1);
const DAY_MS = 24 * 3_600_000;
const instant = fc.oneof(
  fc.integer({ min: FIRST_INSTANT, max: LAST_INSTANT }),
  fc.integer({ min: Date.UTC(2026, 2, 7), max: Date.UTC(2026, 2, 9) }),
  fc.integer({ min: Date.UTC(2026, 9, 31), max: Date.UTC(2026, 10, 2) }),
  fc.integer({ min: Date.UTC(2026, 3, 4) - DAY_MS, max: Date.UTC(2026, 3, 6) }),
);

const time = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
  .map(([hour, minute]) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);

const schedules = fc.oneof<Array<fc.Arbitrary<Schedule>>>(
  fc.integer({ min: 0, max: 59 }).map((minute) => ({ kind: 'hourly', minute })),
  fc
    .tuple(fc.integer({ min: 1, max: 48 }), fc.integer({ min: FIRST_INSTANT, max: LAST_INSTANT }))
    .map(([hours, startAt]) => ({
      kind: 'everyNHours',
      hours,
      startAt: new Date(startAt).toISOString(),
    })),
  time.map((at) => ({ kind: 'daily', time: at })),
  fc
    .tuple(time, fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1 }))
    .map(([at, weekdays]) => ({ kind: 'weekly', time: at, weekdays })),
  fc
    .tuple(time, fc.oneof(fc.integer({ min: 1, max: 31 }), fc.constant('last' as const)))
    .map(([at, dayOfMonth]) => ({ kind: 'monthly', time: at, dayOfMonth })),
  fc
    .tuple(fc.integer({ min: 0, max: 59 }), fc.integer({ min: 0, max: 23 }))
    .map(([minute, hour]) => ({ kind: 'cron', expression: `${minute} ${hour} * * *` })),
  fc.integer({ min: FIRST_INSTANT, max: LAST_INSTANT }).map((at) => ({
    kind: 'once',
    at: new Date(at).toISOString(),
  })),
);

interface Wall {
  year: number;
  month: number;
  day: number;
  weekday: number;
  minuteOfDay: number;
  minute: number;
}

const wallOf = (instantMs: number, timeZone: string): Wall => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(instantMs));
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const [year, month, day] = [read('year'), read('month'), read('day')];
  return {
    year,
    month,
    day,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    minuteOfDay: read('hour') * 60 + read('minute'),
    minute: read('minute'),
  };
};

const minuteOfDayOf = (clock: string): number => {
  const [hour, minute] = clock.split(':').map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
};

const HOUR_MS = 3_600_000;

const matchesSchedule = (schedule: Schedule, found: number, timeZone: string): boolean => {
  const wall = wallOf(found, timeZone);
  const sameOrAfterSkippedGap = (wanted: number): boolean =>
    wall.minuteOfDay >= wanted && wall.minuteOfDay - wanted <= 60;
  switch (schedule.kind) {
    case 'once':
      return found === Date.parse(schedule.at);
    case 'hourly':
      return wall.minute === schedule.minute;
    case 'everyNHours':
      return (
        found >= Date.parse(schedule.startAt) &&
        (found - Date.parse(schedule.startAt)) % (schedule.hours * HOUR_MS) === 0
      );
    case 'daily':
      return sameOrAfterSkippedGap(minuteOfDayOf(schedule.time));
    case 'weekly':
      return (
        schedule.weekdays.includes(wall.weekday) &&
        sameOrAfterSkippedGap(minuteOfDayOf(schedule.time))
      );
    case 'monthly': {
      const lastDay = new Date(Date.UTC(wall.year, wall.month, 0)).getUTCDate();
      const wantedDay =
        schedule.dayOfMonth === 'last' ? lastDay : Math.min(schedule.dayOfMonth, lastDay);
      return wall.day === wantedDay && sameOrAfterSkippedGap(minuteOfDayOf(schedule.time));
    }
    case 'cron': {
      const [minute, hour] = schedule.expression.split(' ').map(Number);
      return sameOrAfterSkippedGap((hour ?? 0) * 60 + (minute ?? 0));
    }
    default:
      return false;
  }
};

// Bug: a preview or the sweep walking forward from a due time landing on the same time again (a job
// run twice in a row), a due time that is not the schedule's own in the job's zone (a weekday read in
// UTC, a day the month lacks, an every-N-hours job drifting through a daylight saving change), or a
// due time skipped over because the answer is later than the first one. Tier: High (a wrong time
// runs an agent at the wrong moment, or never).
test('High: a next due time not after now, not on the schedule in the job’s zone, or later than the first one', () => {
  assertProperty(
    fc.property(schedules, zone, instant, (schedule, timeZone, after) => {
      const found = nextDue(schedule, timeZone, new Date(after));
      if (found === null) return schedule.kind === 'once' && Date.parse(schedule.at) <= after;
      const foundMs = found.getTime();
      if (foundMs <= after || !matchesSchedule(schedule, foundMs, timeZone)) return false;
      const justBefore = nextDue(schedule, timeZone, new Date(foundMs - 1));
      const thereafter = nextDue(schedule, timeZone, found);
      return (
        justBefore?.getTime() === foundMs &&
        (thereafter === null ? schedule.kind === 'once' : thereafter.getTime() > foundMs)
      );
    }),
  );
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
