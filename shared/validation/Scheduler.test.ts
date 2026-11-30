import { expect, test } from 'bun:test';
import * as v from 'valibot';

import { ScheduledJobInputSchema, ScheduledJobUpdateSchema, ScheduleSchema } from './Scheduler';

/*
 * Schedule validation: what the picker may save. Tier: High (untrusted input to a rule that starts
 * agents). Bugs caught: a schedule with a field of another kind saved and read wrongly, a time or
 * day out of range, a weekly job with no day (it would never run), a cron expression with the wrong
 * number of fields, and a schedule saved without its time zone (read in UTC by mistake).
 */

const ok = (input: unknown): boolean => v.safeParse(ScheduleSchema, input).success;

test.each<[string, unknown, boolean]>([
  ['once with an instant', { kind: 'once', at: '2026-12-01T09:00:00Z' }, true],
  ['once with text', { kind: 'once', at: 'tomorrow' }, false],
  ['hourly minute 0 and 59', { kind: 'hourly', minute: 59 }, true],
  ['hourly minute 60', { kind: 'hourly', minute: 60 }, false],
  ['hourly minute 1.5', { kind: 'hourly', minute: 1.5 }, false],
  ['every 1 hour', { kind: 'everyNHours', hours: 1, startAt: '2026-12-01T09:00:00Z' }, true],
  ['every 0 hours', { kind: 'everyNHours', hours: 0, startAt: '2026-12-01T09:00:00Z' }, false],
  [
    'every 2161 hours',
    { kind: 'everyNHours', hours: 2161, startAt: '2026-12-01T09:00:00Z' },
    false,
  ],
  ['daily 23:59', { kind: 'daily', time: '23:59' }, true],
  ['daily 24:00', { kind: 'daily', time: '24:00' }, false],
  ['daily 9:00 (no leading zero)', { kind: 'daily', time: '9:00' }, false],
  ['weekly with days', { kind: 'weekly', time: '09:00', weekdays: [1, 3] }, true],
  ['weekly with no day', { kind: 'weekly', time: '09:00', weekdays: [] }, false],
  ['weekly with day 7', { kind: 'weekly', time: '09:00', weekdays: [7] }, false],
  ['monthly day 31', { kind: 'monthly', time: '09:00', dayOfMonth: 31 }, true],
  ['monthly last', { kind: 'monthly', time: '09:00', dayOfMonth: 'last' }, true],
  ['monthly day 0', { kind: 'monthly', time: '09:00', dayOfMonth: 0 }, false],
  ['monthly day 32', { kind: 'monthly', time: '09:00', dayOfMonth: 32 }, false],
  ['cron of five fields', { kind: 'cron', expression: '0 9 * * 1-5' }, true],
  ['cron of six fields', { kind: 'cron', expression: '0 0 9 * * 1-5' }, false],
  ['cron with a bad value', { kind: 'cron', expression: '61 9 * * *' }, false],
  ['an unknown kind', { kind: 'yearly' }, false],
])('schedule: %s', (_name, input, valid) => {
  expect(ok(input)).toBe(valid);
});

test('weekdays are saved once each, in order', () => {
  const parsed = v.parse(ScheduleSchema, { kind: 'weekly', time: '09:00', weekdays: [3, 1, 3] });
  expect(parsed).toEqual({ kind: 'weekly', time: '09:00', weekdays: [1, 3] });
});

const job = {
  name: 'Nightly',
  agentId: 1,
  projectId: null,
  brief: 'Look',
  schedule: { kind: 'daily', time: '09:00' },
  timeZone: 'Europe/London',
};

test('a job needs a known time zone and defaults to on', () => {
  expect(v.parse(ScheduledJobInputSchema, job).enabled).toBe(true);
  expect(v.safeParse(ScheduledJobInputSchema, { ...job, timeZone: 'Mars/Olympus' }).success).toBe(
    false,
  );
  expect(v.safeParse(ScheduledJobInputSchema, { ...job, timeZone: undefined }).success).toBe(false);
  expect(v.safeParse(ScheduledJobInputSchema, { ...job, name: '   ' }).success).toBe(false);
});

test('an update sends the schedule and its zone together, and something to change', () => {
  const update = (fields: unknown): boolean =>
    v.safeParse(ScheduledJobUpdateSchema, fields).success;
  expect(update({})).toBe(false);
  expect(update({ enabled: false })).toBe(true);
  expect(update({ schedule: job.schedule })).toBe(false);
  expect(update({ timeZone: 'UTC' })).toBe(false);
  expect(update({ schedule: job.schedule, timeZone: 'UTC' })).toBe(true);
});
