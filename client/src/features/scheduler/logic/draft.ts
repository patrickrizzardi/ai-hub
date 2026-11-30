import { cronProblem } from '@shared/utils/schedule';
import type { ScheduleInput, ScheduledJobView } from '@shared/validation/Scheduler';
import { EVERY_N_HOURS_MAX, JOB_BRIEF_MAX, JOB_NAME_MAX } from '@shared/validation/Scheduler';

import { cronRefusal } from './words';

/*
 * The job form's draft (docs/mockups frames 8 and 9, card #451). The form edits this copy of the
 * job, never the cached server row, so a background refresh cannot wipe what is typed. The fields
 * are the texts the inputs hold; `scheduleOf` turns them into the contract's schedule or says in
 * words why it cannot, and `changesOf` says which fields differ from the saved job.
 *
 * Times are the browser's wall clock: the hub is sent the browser's IANA zone with every schedule,
 * so "09:00" means 09:00 where the owner is.
 */

export const simpleRepeats = [
  'once',
  'hourly',
  'everyNHours',
  'daily',
  'weekly',
  'monthly',
] as const;
export type SimpleRepeat = (typeof simpleRepeats)[number];

export const repeatLabels: Readonly<Record<SimpleRepeat, string>> = {
  once: 'Once',
  hourly: 'Hourly',
  everyNHours: 'Every N hours',
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

export interface ScheduleDraft {
  readonly repeat: SimpleRepeat;
  /** Showing the cron expression instead of the simple choices. */
  readonly advanced: boolean;
  readonly expression: string;
  /** Once: the date, as a date input holds it (2026-12-02). */
  readonly onceDate: string;
  /** Once, daily, weekly and monthly: the time, as HH:mm. */
  readonly time: string;
  /** Hourly: minutes past the hour. */
  readonly minute: string;
  /** Every N hours: N. */
  readonly hours: string;
  /** Every N hours: the time of day the count starts from, as HH:mm. */
  readonly startTime: string;
  /** Weekly: 0 is Sunday. */
  readonly weekdays: ReadonlyArray<number>;
  /** Monthly: '1' to '31', or 'last'. */
  readonly dayOfMonth: string;
}

export interface JobDraft {
  readonly name: string;
  /** The agent's id as the Select holds it; empty until one is picked. */
  readonly agentId: string;
  /** The project's id as the Select holds it, or NO_PROJECT. */
  readonly projectId: string;
  readonly brief: string;
  readonly schedule: ScheduleDraft;
}

export const NO_PROJECT = 'none';

const pad = (value: number): string => String(value).padStart(2, '0');

/** A date input's value for an instant, in the browser's zone: 2026-12-02. */
export const dateInputOf = (at: Date): string =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

/** A time input's value for an instant, in the browser's zone: 14:30. */
export const timeInputOf = (at: Date): string => `${pad(at.getHours())}:${pad(at.getMinutes())}`;

const DAY_MS = 86_400_000;

/** The schedule draft a new job starts from: daily at 09:00. */
export const defaultScheduleDraft = (now: Date): ScheduleDraft => ({
  repeat: 'daily',
  advanced: false,
  expression: '',
  onceDate: dateInputOf(new Date(now.getTime() + DAY_MS)),
  time: '09:00',
  minute: '0',
  hours: '4',
  startTime: '00:00',
  weekdays: [1],
  dayOfMonth: '1',
});

/** The draft for a saved schedule. */
export const scheduleDraftOf = (schedule: ScheduleInput, now: Date): ScheduleDraft => {
  const base = defaultScheduleDraft(now);
  switch (schedule.kind) {
    case 'once': {
      const at = new Date(schedule.at);
      return { ...base, repeat: 'once', onceDate: dateInputOf(at), time: timeInputOf(at) };
    }
    case 'hourly':
      return { ...base, repeat: 'hourly', minute: String(schedule.minute) };
    case 'everyNHours':
      return {
        ...base,
        repeat: 'everyNHours',
        hours: String(schedule.hours),
        startTime: timeInputOf(new Date(schedule.startAt)),
      };
    case 'daily':
      return { ...base, repeat: 'daily', time: schedule.time };
    case 'weekly':
      return { ...base, repeat: 'weekly', time: schedule.time, weekdays: schedule.weekdays };
    case 'monthly':
      return {
        ...base,
        repeat: 'monthly',
        time: schedule.time,
        dayOfMonth: String(schedule.dayOfMonth),
      };
    case 'cron':
      return { ...base, advanced: true, expression: schedule.expression };
    default: {
      const unknown: never = schedule;
      throw new Error(`Unknown schedule kind in ${JSON.stringify(unknown)}`);
    }
  }
};

export const emptyJobDraft = (now: Date): JobDraft => ({
  name: '',
  agentId: '',
  projectId: NO_PROJECT,
  brief: '',
  schedule: defaultScheduleDraft(now),
});

export const jobDraftOf = (job: ScheduledJobView, now: Date): JobDraft => ({
  name: job.name,
  agentId: String(job.agentId),
  projectId: job.projectId === null ? NO_PROJECT : String(job.projectId),
  brief: job.brief,
  schedule: scheduleDraftOf(job.schedule, now),
});

export type ScheduleField =
  'onceDate' | 'time' | 'minute' | 'hours' | 'startTime' | 'weekdays' | 'dayOfMonth' | 'expression';

export interface ScheduleProblem {
  readonly field: ScheduleField;
  /** Words for the line under the field. */
  readonly message: string;
}

export type ScheduleResult =
  | { readonly ok: true; readonly schedule: ScheduleInput }
  | { readonly ok: false; readonly problem: ScheduleProblem };

const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const fail = (field: ScheduleField, message: string): ScheduleResult => ({
  ok: false,
  problem: { field, message },
});

/** The instant a date and a time input name, in the browser's zone; null when either is not a real moment. */
export const instantOf = (date: string, time: string): Date | null => {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (day === null || clock === null) {
    return null;
  }
  const at = new Date(
    Number(day[1]),
    Number(day[2]) - 1,
    Number(day[3]),
    Number(clock[1]),
    Number(clock[2]),
  );
  return Number.isNaN(at.getTime()) ? null : at;
};

const timeProblem = (field: 'time' | 'startTime', text: string): ScheduleResult | null =>
  timePattern.test(text) ? null : fail(field, 'Pick a time.');

const onceOf = (draft: ScheduleDraft, now: Date): ScheduleResult => {
  const bad = timeProblem('time', draft.time);
  if (bad !== null) {
    return bad;
  }
  const at = instantOf(draft.onceDate, draft.time);
  if (at === null) {
    return fail('onceDate', 'Pick a date.');
  }
  return at.getTime() > now.getTime()
    ? { ok: true, schedule: { kind: 'once', at: at.toISOString() } }
    : fail('onceDate', 'Pick a time after now.');
};

const hourlyOf = (draft: ScheduleDraft): ScheduleResult => {
  const minute = Number(draft.minute);
  return draft.minute.trim() !== '' && Number.isInteger(minute) && minute >= 0 && minute <= 59
    ? { ok: true, schedule: { kind: 'hourly', minute } }
    : fail('minute', 'Minutes past the hour must be 0–59.');
};

const everyNHoursOf = (draft: ScheduleDraft, now: Date): ScheduleResult => {
  const hours = Number(draft.hours);
  const hoursOk =
    draft.hours.trim() !== '' &&
    Number.isInteger(hours) &&
    hours >= 1 &&
    hours <= EVERY_N_HOURS_MAX;
  if (!hoursOk) {
    return fail('hours', `Hours must be a whole number from 1 to ${EVERY_N_HOURS_MAX}.`);
  }
  const bad = timeProblem('startTime', draft.startTime);
  if (bad !== null) {
    return bad;
  }
  const start = instantOf(dateInputOf(now), draft.startTime);
  return start === null
    ? fail('startTime', 'Pick a time.')
    : { ok: true, schedule: { kind: 'everyNHours', hours, startAt: start.toISOString() } };
};

const weeklyOf = (draft: ScheduleDraft): ScheduleResult => {
  if (draft.weekdays.length === 0) {
    return fail('weekdays', 'Pick at least one day.');
  }
  return (
    timeProblem('time', draft.time) ?? {
      ok: true,
      schedule: {
        kind: 'weekly',
        time: draft.time,
        weekdays: [...draft.weekdays].sort((a, b) => a - b),
      },
    }
  );
};

const monthlyOf = (draft: ScheduleDraft): ScheduleResult => {
  const dayOfMonth = draft.dayOfMonth === 'last' ? 'last' : Number(draft.dayOfMonth);
  const dayOk =
    dayOfMonth === 'last' || (Number.isInteger(dayOfMonth) && dayOfMonth >= 1 && dayOfMonth <= 31);
  if (!dayOk) {
    return fail('dayOfMonth', 'Pick a day from 1 to 31, or the last day.');
  }
  return (
    timeProblem('time', draft.time) ?? {
      ok: true,
      schedule: { kind: 'monthly', time: draft.time, dayOfMonth },
    }
  );
};

const cronOf = (draft: ScheduleDraft): ScheduleResult => {
  const expression = draft.expression.trim();
  const problem = cronProblem(expression);
  return problem === null
    ? { ok: true, schedule: { kind: 'cron', expression } }
    : fail('expression', cronRefusal(problem));
};

/**
 * The contract's schedule for a draft, or the problem in words ("Pick a time after now."). `now`
 * judges a once job's time: the hub refuses a past one, and the form says so first.
 */
export const scheduleOf = (draft: ScheduleDraft, now: Date): ScheduleResult => {
  if (draft.advanced) {
    return cronOf(draft);
  }
  switch (draft.repeat) {
    case 'once':
      return onceOf(draft, now);
    case 'hourly':
      return hourlyOf(draft);
    case 'everyNHours':
      return everyNHoursOf(draft, now);
    case 'daily':
      return (
        timeProblem('time', draft.time) ?? {
          ok: true,
          schedule: { kind: 'daily', time: draft.time },
        }
      );
    case 'weekly':
      return weeklyOf(draft);
    case 'monthly':
      return monthlyOf(draft);
    default: {
      const unknown: never = draft.repeat;
      throw new Error(`Unknown repeat in ${JSON.stringify(unknown)}`);
    }
  }
};

/**
 * The fields of a schedule draft that count: those of the chosen repeat (or the expression), so
 * the leftovers of a repeat the owner left do not read as changes.
 */
const scheduleKeyOf = (draft: ScheduleDraft): string => {
  if (draft.advanced) {
    return JSON.stringify(['cron', draft.expression.trim()]);
  }
  switch (draft.repeat) {
    case 'once':
      return JSON.stringify(['once', draft.onceDate, draft.time]);
    case 'hourly':
      return JSON.stringify(['hourly', draft.minute]);
    case 'everyNHours':
      return JSON.stringify(['everyNHours', draft.hours, draft.startTime]);
    case 'daily':
      return JSON.stringify(['daily', draft.time]);
    case 'weekly':
      return JSON.stringify(['weekly', draft.time, [...draft.weekdays].sort((a, b) => a - b)]);
    case 'monthly':
      return JSON.stringify(['monthly', draft.time, draft.dayOfMonth]);
    default: {
      const unknown: never = draft.repeat;
      throw new Error(`Unknown repeat in ${JSON.stringify(unknown)}`);
    }
  }
};

export type JobField = 'name' | 'agentId' | 'projectId' | 'brief' | 'schedule';

/** The fields of `draft` that differ from `saved`: what Save changes would send. */
export const changesOf = (saved: JobDraft, draft: JobDraft): Array<JobField> => {
  const changed: Array<JobField> = [];
  if (draft.name !== saved.name) {
    changed.push('name');
  }
  if (draft.agentId !== saved.agentId) {
    changed.push('agentId');
  }
  if (draft.projectId !== saved.projectId) {
    changed.push('projectId');
  }
  if (draft.brief !== saved.brief) {
    changed.push('brief');
  }
  if (scheduleKeyOf(draft.schedule) !== scheduleKeyOf(saved.schedule)) {
    changed.push('schedule');
  }
  return changed;
};

/** What a job still needs before it can be saved, as short phrases ("a name"); empty when it is complete. */
export const missingOf = (draft: JobDraft): Array<string> =>
  (
    [
      [draft.name.trim() === '', 'a name'],
      [draft.name.length > JOB_NAME_MAX, `a name of ${JOB_NAME_MAX} characters or fewer`],
      [draft.agentId === '', 'an agent'],
      [draft.brief.trim() === '', 'a brief'],
      [draft.brief.length > JOB_BRIEF_MAX, `a brief of ${JOB_BRIEF_MAX} characters or fewer`],
    ] as const
  )
    .filter(([missing]) => missing)
    .map(([, words]) => words);

/** "HH:mm" for a plain hour and minute of a cron expression; null when either is not a number or not a time. */
const fixedTimeOf = (hour: string, minute: string): string | null => {
  if (!/^\d+$/.test(hour) || !/^\d+$/.test(minute)) {
    return null;
  }
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  return timePattern.test(time) ? time : null;
};

/** The daily, weekly or monthly choice for a fixed time and the day fields of a cron expression. */
const dayChoiceOf = (
  base: ScheduleDraft,
  time: string,
  dayOfMonth: string,
  dayOfWeek: string,
): ScheduleDraft | null => {
  if (dayOfMonth === '*' && dayOfWeek === '*') {
    return { ...base, advanced: false, repeat: 'daily', time };
  }
  if (dayOfMonth === '*' && /^[0-6](,[0-6])*$/.test(dayOfWeek)) {
    const weekdays = dayOfWeek.split(',').map(Number);
    return { ...base, advanced: false, repeat: 'weekly', time, weekdays };
  }
  const day = /^\d+$/.test(dayOfMonth) ? Number(dayOfMonth) : 0;
  return dayOfWeek === '*' && day >= 1 && day <= 31
    ? { ...base, advanced: false, repeat: 'monthly', time, dayOfMonth: String(day) }
    : null;
};

/**
 * The simple choice an expression says, for "Back to simple choices": hourly, daily, weekly or
 * monthly at one fixed time. Null when no choice says the same, and the caller asks before it
 * replaces the expression.
 */
export const simpleChoiceOf = (expression: string, base: ScheduleDraft): ScheduleDraft | null => {
  const fields = expression.trim().split(/\s+/);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  if (
    fields.length !== 5 ||
    month !== '*' ||
    minute === undefined ||
    hour === undefined ||
    dayOfMonth === undefined ||
    dayOfWeek === undefined ||
    !/^\d+$/.test(minute)
  ) {
    return null;
  }
  if (hour === '*' && dayOfMonth === '*' && dayOfWeek === '*') {
    return { ...base, advanced: false, repeat: 'hourly', minute: String(Number(minute)) };
  }
  const time = fixedTimeOf(hour, minute);
  return time === null ? null : dayChoiceOf(base, time, dayOfMonth, dayOfWeek);
};
