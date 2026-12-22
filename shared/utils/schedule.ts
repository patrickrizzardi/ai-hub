import { Cron } from 'croner';

/*
 * When a scheduled job is next due: one pure function, nextDue, from a schedule, the job's IANA time
 * zone and an instant to the first due time after it. The server's sweep (server/modules/scheduler)
 * and the client's picker (the "next run" line, the refusal under a bad cron expression) call this
 * one function, so they never disagree about a time.
 *
 * The kinds (the shapes are in shared/validation/Scheduler.ts):
 *  - once         one instant; null once it has passed.
 *  - hourly       every hour at `minute` past, by the zone's clock.
 *  - everyNHours  an instant every `hours` elapsed hours counted from `startAt`, so a daylight saving
 *                 change never moves it.
 *  - daily, weekly, monthly: a wall-clock time in the zone, on every day, on the chosen weekdays
 *                 (0 is Sunday), or on a day of the month (1-31, or 'last'). A day 29-31 in a shorter
 *                 month runs on that month's last day.
 *  - cron         a five-field expression, read by croner in the zone. Both day fields given means
 *                 either matches (croner's default, the standard rule). A day-of-month the month lacks
 *                 (31 in April) is skipped, as cron does.
 *
 * Daylight saving, for the wall-clock kinds: a time the clock skips (02:30 on the spring day) runs at
 * the same distance after the gap (03:30), once; a time it repeats (01:30 on the autumn day) runs
 * at its first pass, once.
 */

export type Schedule =
  | { kind: 'once'; at: string }
  | { kind: 'hourly'; minute: number }
  | { kind: 'everyNHours'; hours: number; startAt: string }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; weekdays: Array<number> }
  | { kind: 'monthly'; time: string; dayOfMonth: number | 'last' }
  | { kind: 'cron'; expression: string };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// Time zones are looked up through Intl; building a formatter is the slow part, so one per zone.
const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterOf = (timeZone: string): Intl.DateTimeFormat => {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  const made = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  formatters.set(timeZone, made);
  return made;
};

/** Whether Intl knows the zone name. */
export const isTimeZone = (timeZone: string): boolean => {
  try {
    formatterOf(timeZone);
    return true;
  } catch {
    return false;
  }
};

interface WallClock {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
}

const wallClockAt = (instantMs: number, timeZone: string): WallClock => {
  const parts = formatterOf(timeZone).formatToParts(new Date(instantMs));
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  };
};

// The zone's offset from UTC at an instant, in ms (positive east), to the minute.
const offsetAt = (instantMs: number, timeZone: string): number => {
  const clock = wallClockAt(instantMs, timeZone);
  const wallAsUtc = Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute);
  return wallAsUtc - Math.floor(instantMs / MINUTE_MS) * MINUTE_MS;
};

/*
 * The instant the zone's clock shows `wallAsUtc` (the wall time written as if it were UTC) at: the
 * first one when the clock shows it twice, and for a time the clock skips the same distance after
 * the gap as it is after the gap's start. O(1) time and memory: two offset reads either side.
 */
const instantOfWall = (wallAsUtc: number, timeZone: string): number => {
  const before = offsetAt(wallAsUtc - DAY_MS, timeZone);
  const after = offsetAt(wallAsUtc + DAY_MS, timeZone);
  const candidates = [...new Set([before, after])]
    .map((offset) => wallAsUtc - offset)
    .filter((instant) => offsetAt(instant, timeZone) === wallAsUtc - instant);
  if (candidates.length > 0) return Math.min(...candidates);
  return wallAsUtc - before;
};

const parseTime = (time: string): { hour: number; minute: number } => {
  const [hour, minute] = time.split(':').map(Number);
  return { hour: hour ?? 0, minute: minute ?? 0 };
};

const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

// The wall clock of the day `offset` days after the one `after` falls on in the zone.
const dayAfter = (
  after: number,
  timeZone: string,
  offset: number,
): { year: number; month: number; day: number; weekday: number } => {
  const today = wallClockAt(after, timeZone);
  const moved = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
  return {
    year: moved.getUTCFullYear(),
    month: moved.getUTCMonth() + 1,
    day: moved.getUTCDate(),
    weekday: moved.getUTCDay(),
  };
};

interface CivilDay {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

// Day-by-day search for the first day that `matches` whose wall time is after the instant.
// O(searchDays) time, O(1) memory.
const nextOnMatchingDay = (
  from: { after: number; timeZone: string; time: string },
  searchDays: number,
  matches: (day: CivilDay) => boolean,
): number | null => {
  const { hour, minute } = parseTime(from.time);
  for (let offset = 0; offset <= searchDays; offset += 1) {
    const day = dayAfter(from.after, from.timeZone, offset);
    if (!matches(day)) continue;
    const instant = instantOfWall(
      Date.UTC(day.year, day.month - 1, day.day, hour, minute),
      from.timeZone,
    );
    if (instant > from.after) return instant;
  }
  return null;
};

const QUARTER_HOUR_MS = 15 * MINUTE_MS;
const HOURLY_SEARCH_STEPS = 8 * 4;

const nextHourly = (after: number, timeZone: string, minute: number): number => {
  const firstMinuteAfter = Math.floor(after / MINUTE_MS) + 1;
  const gridRemainder = (((minute - firstMinuteAfter) % 15) + 15) % 15;
  const firstOnGrid = (firstMinuteAfter + gridRemainder) * MINUTE_MS;
  for (let step = 0; step < HOURLY_SEARCH_STEPS; step += 1) {
    const candidate = firstOnGrid + step * QUARTER_HOUR_MS;
    if (wallClockAt(candidate, timeZone).minute === minute) return candidate;
  }
  throw new Error(`No hourly due time at minute ${minute} found in ${timeZone} after ${after}`);
};

const nextEveryNHours = (after: number, hours: number, startAt: number): number => {
  const step = hours * HOUR_MS;
  if (after < startAt) return startAt;
  return startAt + (Math.floor((after - startAt) / step) + 1) * step;
};

const croner = (expression: string, timeZone: string): Cron =>
  new Cron(expression, { timezone: timeZone });

/**
 * The first due time strictly after `after`, or null when the schedule has none (a once job that has
 * passed, a cron expression that never matches). Throws for a time zone or cron expression it cannot
 * read: validate first (scheduleProblem).
 */
export const nextDue = (schedule: Schedule, timeZone: string, after: Date): Date | null => {
  const from = after.getTime();
  switch (schedule.kind) {
    case 'once': {
      const at = Date.parse(schedule.at);
      return at > from ? new Date(at) : null;
    }
    case 'hourly':
      return new Date(nextHourly(from, timeZone, schedule.minute));
    case 'everyNHours':
      return new Date(nextEveryNHours(from, schedule.hours, Date.parse(schedule.startAt)));
    case 'daily': {
      const found = nextOnMatchingDay(
        { after: from, timeZone, time: schedule.time },
        2,
        () => true,
      );
      return found === null ? null : new Date(found);
    }
    case 'weekly': {
      const found = nextOnMatchingDay({ after: from, timeZone, time: schedule.time }, 8, (day) =>
        schedule.weekdays.includes(day.weekday),
      );
      return found === null ? null : new Date(found);
    }
    case 'monthly': {
      const found = nextOnMatchingDay(
        { after: from, timeZone, time: schedule.time },
        400,
        (day) => {
          const last = daysInMonth(day.year, day.month);
          const wanted =
            schedule.dayOfMonth === 'last' ? last : Math.min(schedule.dayOfMonth, last);
          return day.day === wanted;
        },
      );
      return found === null ? null : new Date(found);
    }
    case 'cron':
      return croner(schedule.expression, timeZone).nextRun(after);
    default: {
      const unknown: never = schedule;
      throw new Error(`Unknown schedule kind in ${JSON.stringify(unknown)}`);
    }
  }
};

/**
 * Why a cron expression cannot be used, or null when it can: not five fields, or a field croner
 * refuses. Words safe to show under the field.
 */
export const cronProblem = (expression: string): string | null => {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return 'Use five fields: minute, hour, day of month, month, day of week';
  }
  try {
    croner(fields.join(' '), 'UTC');
    return null;
  } catch (error) {
    return error instanceof Error
      ? error.message.replace(/^CronPattern: /, '')
      : 'The expression cannot be read';
  }
};
