import { describe, expect, test } from 'bun:test';

import {
  cronRefusal,
  cronWords,
  formatDuration,
  inWords,
  nextRunWords,
  nextShortWords,
  scheduleWords,
} from './words';

/*
 * The words the page shows for times and schedules. Tier: High (client-side formatters; a wrong
 * word tells the owner a wrong time for a run that starts an agent). Bugs caught: a time read in
 * UTC or the browser's zone instead of the job's, "today" or "tomorrow" off by one near midnight,
 * a weekday list out of order, a unit or plural wrong, and a cron expression worded as something it
 * is not (it must say nothing for a shape it does not read).
 */

const zone = 'Europe/London';
// Saturday 29 November 2025, 16:00 in London (winter, UTC+0)
const saturdayAfternoon = new Date('2025-11-29T16:00:00.000Z');

describe('nextRunWords', () => {
  test('a run later the same day reads "Today at"', () => {
    const words = nextRunWords('2025-11-29T19:15:00.000Z', saturdayAfternoon, zone);
    expect(words).toEqual({ when: 'Today at 19:15', relative: 'in 3 hours', clock: '19:15' });
  });

  test('a run tomorrow names the day', () => {
    const words = nextRunWords('2025-11-30T18:00:00.000Z', saturdayAfternoon, zone);
    expect(words).toEqual({
      when: 'Tomorrow, Sunday 30 November at 18:00',
      relative: 'in 1 day',
      clock: 'Sun 30 Nov 18:00',
    });
  });

  test('a run in the small hours after an evening reads "Tonight"', () => {
    const evening = new Date('2025-11-29T21:00:00.000Z');
    const words = nextRunWords('2025-11-30T02:00:00.000Z', evening, zone);
    expect(words.when).toBe('Tonight at 02:00');
    expect(words.relative).toBe('in 5 hours');
    expect(words.clock).toBe('Sun 30 Nov 02:00');
  });

  test('a run days away reads the full date, with the year only when it is another year', () => {
    expect(nextRunWords('2025-12-01T09:00:00.000Z', saturdayAfternoon, zone).when).toBe(
      'Monday 1 December at 09:00',
    );
    expect(nextRunWords('2026-01-05T09:00:00.000Z', saturdayAfternoon, zone).when).toBe(
      'Monday 5 January 2026 at 09:00',
    );
  });

  test('High: the clock time is the time alone today and the short date and time another day (bug: "in under a minute" shown alone read as a run-time limit; the clock time must sit beside it)', () => {
    const soon = nextRunWords('2025-11-29T16:00:30.000Z', saturdayAfternoon, zone);
    expect(soon).toMatchObject({ relative: 'in under a minute', clock: '16:00' });
    expect(nextRunWords('2025-12-01T09:00:00.000Z', saturdayAfternoon, zone)).toMatchObject({
      relative: 'in 2 days',
      clock: 'Mon 1 Dec 09:00',
    });
  });

  test('the day and the time are read in the given zone, not in UTC', () => {
    // 23:30 UTC is already Sunday 00:30 in Berlin (UTC+1)
    const words = nextRunWords('2025-11-29T23:30:00.000Z', saturdayAfternoon, 'Europe/Berlin');
    expect(words.when).toBe('Tomorrow, Sunday 30 November at 00:30');
  });
});

describe('nextShortWords', () => {
  test('reads today, tomorrow, tonight and a date', () => {
    expect(nextShortWords('2025-11-29T19:15:00.000Z', saturdayAfternoon, zone)).toBe(
      'today at 19:15',
    );
    expect(nextShortWords('2025-11-30T18:00:00.000Z', saturdayAfternoon, zone)).toBe(
      'tomorrow at 18:00',
    );
    expect(
      nextShortWords('2025-11-30T02:00:00.000Z', new Date('2025-11-29T21:00:00.000Z'), zone),
    ).toBe('tonight at 02:00');
    expect(nextShortWords('2025-12-02T09:00:00.000Z', saturdayAfternoon, zone)).toBe(
      'Tue 2 Dec at 09:00',
    );
  });
});

describe('inWords', () => {
  test('picks the unit a person would say and pluralises', () => {
    expect(inWords(30_000)).toBe('in under a minute');
    expect(inWords(60_000)).toBe('in 1 minute');
    expect(inWords(15 * 60_000)).toBe('in 15 minutes');
    expect(inWords(7 * 3_600_000)).toBe('in 7 hours');
    expect(inWords(2 * 86_400_000)).toBe('in 2 days');
  });
});

describe('scheduleWords', () => {
  test('reads each kind of schedule in the job list', () => {
    expect(scheduleWords({ kind: 'hourly', minute: 5 }, zone)).toBe('Hourly · at :05');
    expect(
      scheduleWords({ kind: 'everyNHours', hours: 1, startAt: '2025-11-29T00:00:00Z' }, zone),
    ).toBe('Every hour');
    expect(
      scheduleWords({ kind: 'everyNHours', hours: 4, startAt: '2025-11-29T00:00:00Z' }, zone),
    ).toBe('Every 4 hours');
    expect(scheduleWords({ kind: 'daily', time: '09:00' }, zone)).toBe('Daily at 09:00');
    expect(scheduleWords({ kind: 'weekly', weekdays: [0, 4, 1], time: '09:00' }, zone)).toBe(
      'Weekly · Mon, Thu, Sun at 09:00',
    );
    expect(scheduleWords({ kind: 'monthly', dayOfMonth: 'last', time: '08:00' }, zone)).toBe(
      'Monthly · last day at 08:00',
    );
    expect(scheduleWords({ kind: 'monthly', dayOfMonth: 15, time: '08:00' }, zone)).toBe(
      'Monthly · day 15 at 08:00',
    );
    expect(scheduleWords({ kind: 'cron', expression: '0 9 * * 1-5' }, zone)).toBe(
      'Cron · 0 9 * * 1-5',
    );
  });

  test('reads a once job in the zone', () => {
    expect(scheduleWords({ kind: 'once', at: '2025-12-02T14:30:00.000Z' }, zone)).toBe(
      'Once · Tue 2 Dec at 14:30',
    );
  });
});

describe('formatDuration', () => {
  test('reads seconds, minutes, hours and days', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration((4 * 60 + 12) * 1_000)).toBe('4m 12s');
    expect(formatDuration((38 * 60 + 5) * 1_000)).toBe('38m 05s');
    expect(formatDuration((3_600 + 5 * 60) * 1_000)).toBe('1h 05m');
    expect(formatDuration((3 * 86_400 + 2 * 3_600) * 1_000)).toBe('3d 2h');
    expect(formatDuration(-5)).toBe('0s');
  });
});

describe('cronWords', () => {
  test('reads the common shapes', () => {
    expect(cronWords('30 8 * * 1-5')).toBe('at 08:30, Monday to Friday');
    expect(cronWords('0 9 * * *')).toBe('at 09:00, every day');
    expect(cronWords('15 * * * *')).toBe('every hour at :15, every day');
    expect(cronWords('0 7 * * 1,4')).toBe('at 07:00, Monday and Thursday');
    expect(cronWords('0 6 15 * *')).toBe('at 06:00, on day 15 of the month');
  });

  test('says nothing for a shape it does not read', () => {
    expect(cronWords('*/5 * * * *')).toBeNull();
    expect(cronWords('0 9 1 6 *')).toBeNull();
    expect(cronWords('not cron')).toBeNull();
  });
});

describe('cronRefusal', () => {
  test('words the out-of-range refusals and passes any other through', () => {
    expect(cronRefusal('Invalid value for hour: 25')).toBe('The hour must be 0–23; this says 25.');
    expect(cronRefusal('Invalid value for dayOfWeek: 9')).toBe(
      'The day of the week must be 0–7; this says 9.',
    );
    expect(cronRefusal('Something else')).toBe('Something else');
  });
});
