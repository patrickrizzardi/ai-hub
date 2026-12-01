import { describe, expect, test } from 'bun:test';

import type { JobDraft, ScheduleDraft } from './draft';
import {
  changesOf,
  defaultScheduleDraft,
  instantOf,
  missingOf,
  scheduleOf,
  simpleChoiceOf,
} from './draft';

/*
 * The job form's draft, turned into the schedule the hub saves. Tier: High (a reducer from text
 * fields to the untrusted input of a rule that starts agents). Bugs caught: a field of another
 * repeat saved or reported as a change, a weekly job with no day or a past once job sent to the
 * hub, an every-N-hours job starting at the wrong instant, and a cron expression that says a
 * simple schedule shown as an opaque one.
 */

const now = new Date(2025, 10, 29, 16, 0);
const base = defaultScheduleDraft(now);
const draftOf = (over: Partial<ScheduleDraft>): ScheduleDraft => ({ ...base, ...over });

describe('scheduleOf', () => {
  test('builds each simple schedule from its fields', () => {
    expect(scheduleOf(draftOf({ repeat: 'hourly', minute: '15' }), now)).toEqual({
      ok: true,
      schedule: { kind: 'hourly', minute: 15 },
    });
    expect(scheduleOf(draftOf({ repeat: 'daily', time: '07:30' }), now)).toEqual({
      ok: true,
      schedule: { kind: 'daily', time: '07:30' },
    });
    expect(scheduleOf(draftOf({ repeat: 'weekly', weekdays: [4, 1], time: '09:00' }), now)).toEqual(
      { ok: true, schedule: { kind: 'weekly', weekdays: [1, 4], time: '09:00' } },
    );
    expect(scheduleOf(draftOf({ repeat: 'monthly', dayOfMonth: 'last' }), now)).toEqual({
      ok: true,
      schedule: { kind: 'monthly', dayOfMonth: 'last', time: '09:00' },
    });
    expect(scheduleOf(draftOf({ advanced: true, expression: ' 0 9 * * 1-5 ' }), now)).toEqual({
      ok: true,
      schedule: { kind: 'cron', expression: '0 9 * * 1-5' },
    });
  });

  test('every N hours starts from the chosen time today', () => {
    const result = scheduleOf(
      draftOf({ repeat: 'everyNHours', hours: '6', startTime: '02:00' }),
      now,
    );
    expect(result).toEqual({
      ok: true,
      schedule: {
        kind: 'everyNHours',
        hours: 6,
        startAt: new Date(2025, 10, 29, 2, 0).toISOString(),
      },
    });
  });

  test('a once job in the future is accepted and one in the past is refused', () => {
    const future = scheduleOf(
      draftOf({ repeat: 'once', onceDate: '2025-12-02', time: '14:30' }),
      now,
    );
    expect(future).toEqual({
      ok: true,
      schedule: { kind: 'once', at: new Date(2025, 11, 2, 14, 30).toISOString() },
    });
    const past = scheduleOf(
      draftOf({ repeat: 'once', onceDate: '2025-11-01', time: '14:30' }),
      now,
    );
    expect(past).toEqual({
      ok: false,
      problem: { field: 'onceDate', message: 'Pick a time after now.' },
    });
  });

  test('says in words what is wrong with each field', () => {
    const problemOf = (over: Partial<ScheduleDraft>): unknown => {
      const result = scheduleOf(draftOf(over), now);
      return result.ok ? null : result.problem;
    };
    expect(problemOf({ repeat: 'weekly', weekdays: [] })).toEqual({
      field: 'weekdays',
      message: 'Pick at least one day.',
    });
    expect(problemOf({ repeat: 'daily', time: '25:00' })).toEqual({
      field: 'time',
      message: 'Pick a time.',
    });
    expect(problemOf({ repeat: 'hourly', minute: '75' })).toEqual({
      field: 'minute',
      message: 'Minutes past the hour must be 0–59.',
    });
    expect(problemOf({ repeat: 'monthly', dayOfMonth: '32' })).toEqual({
      field: 'dayOfMonth',
      message: 'Pick a day from 1 to 31, or the last day.',
    });
    expect(problemOf({ advanced: true, expression: '0 25 * * *' })).toEqual({
      field: 'expression',
      message: 'The hour must be 0–23; this says 25.',
    });
  });
});

describe('instantOf', () => {
  test('is null for a text that is not a date and a time', () => {
    expect(instantOf('', '09:00')).toBeNull();
    expect(instantOf('2025-12-02', '9am')).toBeNull();
    expect(instantOf('2025-12-02', '09:00')).toEqual(new Date(2025, 11, 2, 9, 0));
  });
});

describe('changesOf and missingOf', () => {
  const saved: JobDraft = {
    name: 'Dependency audit',
    agentId: '1',
    projectId: 'none',
    brief: 'Look for outdated packages.',
    schedule: base,
  };

  test('lists the fields that differ, ignoring leftovers of another repeat', () => {
    expect(changesOf(saved, saved)).toEqual([]);
    expect(changesOf(saved, { ...saved, schedule: { ...base, minute: '30' } })).toEqual([]);
    expect(
      changesOf(saved, { ...saved, name: 'Audit', schedule: { ...base, time: '10:00' } }),
    ).toEqual(['name', 'schedule']);
  });

  test('names what a job still needs', () => {
    expect(missingOf(saved)).toEqual([]);
    expect(missingOf({ ...saved, name: ' ', agentId: '', brief: '' })).toEqual([
      'a name',
      'an agent',
      'a brief',
    ]);
  });
});

describe('simpleChoiceOf', () => {
  test('turns an expression into the choice that says the same', () => {
    expect(simpleChoiceOf('0 9 * * *', base)).toMatchObject({ repeat: 'daily', time: '09:00' });
    expect(simpleChoiceOf('30 8 * * 1,4', base)).toMatchObject({
      repeat: 'weekly',
      time: '08:30',
      weekdays: [1, 4],
    });
    expect(simpleChoiceOf('0 6 15 * *', base)).toMatchObject({
      repeat: 'monthly',
      dayOfMonth: '15',
    });
    expect(simpleChoiceOf('15 * * * *', base)).toMatchObject({ repeat: 'hourly', minute: '15' });
  });

  test('is null when no simple choice says the same', () => {
    expect(simpleChoiceOf('*/5 * * * *', base)).toBeNull();
    expect(simpleChoiceOf('0 9 * * 1-5', base)).toBeNull();
  });
});
