import type { ScheduleInput } from '@shared/validation/Scheduler';

/*
 * The Scheduler's words: schedules, next runs, durations and cron expressions, in plain English
 * (docs/mockups frames 8-12, card #451). Everything is a pure function of its arguments: the time
 * zone and "now" are always passed in, so a test pins them and never reads the clock or the
 * machine's zone.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const monthNames = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const shortWeekday = (weekday: number): string => (weekdayNames[weekday] ?? '').slice(0, 3);

/** The days Monday to Sunday, as the picker lists them: the weekday number (0 is Sunday) of each. */
export const pickerWeekdays: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 0];

export interface ZonedParts {
  readonly year: number;
  /** 1 to 12 */
  readonly month: number;
  readonly day: number;
  /** 0 is Sunday */
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The wall-clock parts of an instant in a time zone. */
export const zonedParts = (at: Date, timeZone: string): ZonedParts => {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  const found = new Map(formatter.formatToParts(at).map((part) => [part.type, part.value]));
  const number = (type: Intl.DateTimeFormatPartTypes): number => Number(found.get(type));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(
    found.get('weekday') ?? '',
  );
  return {
    year: number('year'),
    month: number('month'),
    day: number('day'),
    weekday,
    hour: number('hour'),
    minute: number('minute'),
  };
};

const pad = (value: number): string => String(value).padStart(2, '0');

/** "09:00" */
export const clockLabel = (at: Date, timeZone: string): string => {
  const parts = zonedParts(at, timeZone);
  return `${pad(parts.hour)}:${pad(parts.minute)}`;
};

/** "Monday 1 December", with the year when it is not the year of `now`. */
export const dayLabel = (at: Date, timeZone: string, now: Date): string => {
  const parts = zonedParts(at, timeZone);
  const year = zonedParts(now, timeZone).year === parts.year ? '' : ` ${parts.year}`;
  return `${weekdayNames[parts.weekday]} ${parts.day} ${monthNames[parts.month - 1]}${year}`;
};

/** "Sat 29 Nov 16:00": a run's start in History. */
export const shortMoment = (iso: string, timeZone: string): string => {
  const at = new Date(iso);
  const parts = zonedParts(at, timeZone);
  return `${shortWeekday(parts.weekday)} ${parts.day} ${(monthNames[parts.month - 1] ?? '').slice(0, 3)} ${clockLabel(at, timeZone)}`;
};

/** How far off, by the unit a person would say: "in 15 minutes", "in 7 hours", "in 2 days". */
export const inWords = (ms: number): string => {
  if (ms < MINUTE_MS) {
    return 'in under a minute';
  }
  const plural = (count: number, unit: string): string =>
    `in ${count} ${unit}${count === 1 ? '' : 's'}`;
  if (ms < HOUR_MS) {
    return plural(Math.round(ms / MINUTE_MS), 'minute');
  }
  if (ms < DAY_MS) {
    return plural(Math.round(ms / HOUR_MS), 'hour');
  }
  return plural(Math.round(ms / DAY_MS), 'day');
};

const localDayNumber = (at: Date, timeZone: string): number => {
  const parts = zonedParts(at, timeZone);
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
};

export interface NextRunWords {
  /** "Monday 1 December at 09:00", "Today at 19:15", "Tomorrow, Sunday 30 November at 18:00" */
  readonly when: string;
  /** "in 2 days": how far off the start is */
  readonly relative: string;
  /** The clock time of the start, beside `relative`: "14:05" today, "Mon 1 Dec 09:00" another day */
  readonly clock: string;
}

/** The hour before which a next run on the following day reads as "tonight". */
const TONIGHT_BEFORE_HOUR = 6;
/** The hour from which a next run early the following day reads as "tonight". */
const TONIGHT_FROM_HOUR = 18;

/** A next run in words: the day and time (`when`), and how far off its start is with the clock time beside it. */
export const nextRunWords = (nextIso: string, now: Date, timeZone: string): NextRunWords => {
  const at = new Date(nextIso);
  const time = clockLabel(at, timeZone);
  const daysAway = localDayNumber(at, timeZone) - localDayNumber(now, timeZone);
  const full = dayLabel(at, timeZone, now);
  const relative = inWords(at.getTime() - now.getTime());
  const clock = daysAway <= 0 ? time : shortMoment(nextIso, timeZone);
  if (daysAway <= 0) {
    return { when: `Today at ${time}`, relative, clock };
  }
  if (daysAway === 1) {
    const nowHour = zonedParts(now, timeZone).hour;
    const tonight =
      zonedParts(at, timeZone).hour < TONIGHT_BEFORE_HOUR && nowHour >= TONIGHT_FROM_HOUR;
    return tonight
      ? { when: `Tonight at ${time}`, relative, clock }
      : { when: `Tomorrow, ${full} at ${time}`, relative, clock };
  }
  return { when: `${full} at ${time}`, relative, clock };
};

/** "Mon, Thu" for a weekday list, in week order Monday first. */
export const weekdaysWords = (weekdays: ReadonlyArray<number>): string =>
  pickerWeekdays
    .filter((weekday) => weekdays.includes(weekday))
    .map(shortWeekday)
    .join(', ');

/** A once job's moment in the zone's wall clock: "Tue 2 Dec at 14:30". */
export const onceWords = (at: string, timeZone: string): string => {
  const shown = shortMoment(at, timeZone);
  const parts = shown.split(' ');
  return `${parts.slice(0, 3).join(' ')} at ${parts[3] ?? ''}`;
};

/** A schedule as the job list reads it: "Weekly · Mon, Thu at 09:00". */
export const scheduleWords = (schedule: ScheduleInput, timeZone: string): string => {
  switch (schedule.kind) {
    case 'once':
      return `Once · ${onceWords(schedule.at, timeZone)}`;
    case 'hourly':
      return `Hourly · at :${pad(schedule.minute)}`;
    case 'everyNHours':
      return schedule.hours === 1 ? 'Every hour' : `Every ${schedule.hours} hours`;
    case 'daily':
      return `Daily at ${schedule.time}`;
    case 'weekly':
      return `Weekly · ${weekdaysWords(schedule.weekdays)} at ${schedule.time}`;
    case 'monthly':
      return `Monthly · ${schedule.dayOfMonth === 'last' ? 'last day' : `day ${schedule.dayOfMonth}`} at ${schedule.time}`;
    case 'cron':
      return `Cron · ${schedule.expression}`;
    default: {
      const unknown: never = schedule;
      throw new Error(`Unknown schedule kind in ${JSON.stringify(unknown)}`);
    }
  }
};

/** A run's length: "4m 12s", "38m 05s", "1h 05m", "3d 2h". */
export const formatDuration = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${pad(minutes)}m`;
  }
  return minutes > 0 ? `${minutes}m ${pad(seconds)}s` : `${seconds}s`;
};

/** How long a run has been going, in the words of the Jobs list: "6 min", "2 h 5 min", "3 d". */
export const runningFor = (startedAt: string, now: Date): string => {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(startedAt)) / MINUTE_MS));
  if (minutes < 1) {
    return 'under a minute';
  }
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
  }
  return `${Math.floor(hours / 24)} d`;
};

const cronRanges: Readonly<Record<string, string>> = {
  minute: '0–59',
  hour: '0–23',
  day: '1–31',
  month: '1–12',
  dayOfWeek: '0–7',
};

const cronFieldNames: Readonly<Record<string, string>> = {
  minute: 'minute',
  hour: 'hour',
  day: 'day of the month',
  month: 'month',
  dayOfWeek: 'day of the week',
};

/** croner's refusal as the picker words it: "The hour must be 0–23; this says 25." */
export const cronRefusal = (problem: string): string => {
  const found = /^Invalid value for (\w+): (-?\d+)$/.exec(problem);
  const field = found?.[1];
  const range = field === undefined ? undefined : cronRanges[field];
  if (field === undefined || range === undefined) {
    return problem;
  }
  return `The ${cronFieldNames[field]} must be ${range}; this says ${found?.[2]}.`;
};

const plainNumber = /^\d+$/;

const joinWords = (words: ReadonlyArray<string>): string =>
  words.length < 3
    ? words.join(' and ')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

/** The numbers a day-of-week field lists ("1-5", "1,4"), 7 read as Sunday; null when it is not a plain list of days. */
const weekdayList = (field: string): Array<number> | null => {
  const days: Array<number> = [];
  for (const part of field.split(',')) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range !== null) {
      for (let day = Number(range[1]); day <= Number(range[2]); day += 1) {
        days.push(day % 7);
      }
    } else if (/^\d$/.test(part)) {
      days.push(Number(part) % 7);
    } else {
      return null;
    }
  }
  return [...new Set(days)];
};

/** "Monday to Friday" for a run of consecutive days, else the names listed. */
const weekdayWords = (days: ReadonlyArray<number>): string => {
  const ordered = pickerWeekdays.filter((day) => days.includes(day));
  const [first] = ordered;
  const last = ordered.at(-1);
  if (
    first !== undefined &&
    last !== undefined &&
    ordered.length > 2 &&
    pickerWeekdays.indexOf(last) - pickerWeekdays.indexOf(first) === ordered.length - 1
  ) {
    return `${weekdayNames[first]} to ${weekdayNames[last]}`;
  }
  return joinWords(ordered.map((day) => weekdayNames[day] ?? ''));
};

/** The time part of a reading: "at 08:30", "every hour at :15"; null for an hour field that is not plain. */
const cronWhen = (hour: string, minute: number): string | null => {
  if (hour === '*') {
    return minute === 0 ? 'every hour, on the hour' : `every hour at :${pad(minute)}`;
  }
  return plainNumber.test(hour) ? `at ${pad(Number(hour))}:${pad(minute)}` : null;
};

/**
 * A five-field cron expression read back in words ("at 08:30, Monday to Friday"), for the common
 * shapes: one fixed minute, a fixed hour or every hour, any day, one day of the month, any month,
 * and any days of the week. Null for a shape it does not read: the picker then shows no reading
 * and leaves the next run to say what the expression does.
 */
export const cronWords = (expression: string): string | null => {
  const fields = expression.trim().split(/\s+/);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  if (
    fields.length !== 5 ||
    minute === undefined ||
    hour === undefined ||
    dayOfMonth === undefined ||
    month !== '*' ||
    dayOfWeek === undefined ||
    !plainNumber.test(minute)
  ) {
    return null;
  }
  const when = cronWhen(hour, Number(minute));
  if (when === null) {
    return null;
  }
  if (dayOfMonth === '*' && dayOfWeek === '*') {
    return `${when}, every day`;
  }
  if (dayOfMonth === '*') {
    const days = weekdayList(dayOfWeek);
    return days === null ? null : `${when}, ${weekdayWords(days)}`;
  }
  if (plainNumber.test(dayOfMonth) && dayOfWeek === '*') {
    return `${when}, on day ${Number(dayOfMonth)} of the month`;
  }
  return null;
};

/** A next run in the Jobs list's few words: "today at 19:15", "tonight at 02:00", "tomorrow at 18:00", "Sun 30 Nov at 18:00". */
export const nextShortWords = (nextIso: string, now: Date, timeZone: string): string => {
  const at = new Date(nextIso);
  const time = clockLabel(at, timeZone);
  const daysAway = localDayNumber(at, timeZone) - localDayNumber(now, timeZone);
  if (daysAway <= 0) {
    return `today at ${time}`;
  }
  if (daysAway === 1) {
    const tonight =
      zonedParts(at, timeZone).hour < TONIGHT_BEFORE_HOUR &&
      zonedParts(now, timeZone).hour >= TONIGHT_FROM_HOUR;
    return `${tonight ? 'tonight' : 'tomorrow'} at ${time}`;
  }
  const parts = shortMoment(nextIso, timeZone).split(' ');
  return `${parts.slice(0, 3).join(' ')} at ${time}`;
};
