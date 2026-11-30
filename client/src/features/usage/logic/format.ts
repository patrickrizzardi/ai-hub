import type { TaskStatus } from '@shared/validation/Board';
import type {
  WeekReport,
  ChatUsageRow,
  UsageRange,
  UsageRangeName,
  UsageVerification,
} from '@shared/validation/UsageStats';
import { isFinishedRun } from '@shared/validation/Verification';

import { statusLabels } from '@/lib/cards';

/*
 * How the Usage page words its figures (docs/mockups/usage.html, its fTok, fDur, fPer and fPct).
 * The page counts far more tokens than one session does, so its token count reaches millions
 * ("2.31M"), where the rest of the hub stops at thousands (lib/tokens.ts).
 */

/** A token count: "612", "48k", "2.31M", "12.4M". */
export const formatUsageTokens = (count: number): string => {
  // each band starts where the one below would round up into it, so 999,600 is "1.00M", not "1000k"
  if (count >= 9_995_000) {
    return `${(count / 1e6).toFixed(1)}M`;
  }
  if (count >= 999_500) {
    return `${(count / 1e6).toFixed(2)}M`;
  }
  if (count >= 999.5) {
    return `${Math.round(count / 1e3)}k`;
  }
  return String(Math.round(count));
};

/**
 * A token count with a tenth of a thousand under 10k: "420", "2.9k", "9.2k", then as formatUsageTokens
 * ("64k", "2.31M"). For counts small enough that whole thousands would hide the figure (a Haiku call
 * of about 3k tokens).
 */
export const formatTokensTenths = (count: number): string =>
  count >= 999.5 && count < 9_950 ? `${(count / 1e3).toFixed(1)}k` : formatUsageTokens(count);

/** Agent time from seconds: "42s", "3m 5s", "14m", "2h 7m". */
export const formatUsageSecs = (secs: number): string => {
  const whole = Math.round(secs);
  if (whole >= 600) {
    const minutes = Math.round(whole / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
  }
  if (whole >= 60) {
    return `${Math.floor(whole / 60)}m ${whole % 60}s`;
  }
  return `${whole}s`;
};

/** Tokens per 1% of the week: "1.9M", or "640k" under a million. */
export const formatPerPercent = (tokens: number): string =>
  tokens >= 999_500 ? `${(tokens / 1e6).toFixed(1)}M` : formatUsageTokens(tokens);

/** This week's tokens per 1% of the limit, or null with no week report or a report of 0%. */
export const tokensPerPercentOf = (week: WeekReport | null): number | null =>
  week !== null && week.percent > 0 ? week.tokens / week.percent : null;

/**
 * A row's percent of the weekly limit: the report's percent times the row's tokens over the week's
 * tokens, so rows that add up to the week's tokens add up to the reported percent. Null with no
 * week report.
 */
export const weekSharePercent = (tokens: number, week: WeekReport | null): number | null =>
  week === null ? null : (week.percent * tokens) / week.tokens;

/**
 * Tokens as a share of the weekly limit: "≈ 0.4%", "≈ <0.1%", "≈ 12%", and "≈ 1.3 weeks" from a
 * whole week up. Null with no week report: no share is shown until the account has one.
 */
export const formatWeekShare = (tokens: number, week: WeekReport | null): string | null => {
  const percent = weekSharePercent(tokens, week);
  if (percent === null) {
    return null;
  }
  if (percent === 0) {
    return '0%';
  }
  if (percent >= 99.95) {
    return `≈ ${(percent / 100).toFixed(1)} weeks`;
  }
  if (percent < 0.1) {
    return '≈ <0.1%';
  }
  return `≈ ${percent >= 9.95 ? Math.round(percent) : percent.toFixed(1)}%`;
};

/** A tile's change on the range it compares with. */
export type TileChange =
  | { readonly kind: 'none' } // nothing to compare with: all time
  | { readonly kind: 'empty' } // the earlier range had none
  | { readonly kind: 'change'; readonly text: string }
  // a line in place of a change (a tile that compares with nothing); `dim` sets it in the --dim grey
  // (6:1 on the page) where the usual --faint is 3.2:1, for a tile whose line is a figure to read
  | { readonly kind: 'plain'; readonly text: string; readonly dim?: boolean };

/** A change as a share of what it was (0.12 is "+12%", -0.08 is "−8%"), rounded to a whole percent; a fall carries a true minus sign. */
export const formatChangeRatio = (ratio: number): string => {
  const percent = Math.round(ratio * 100);
  return `${percent >= 0 ? '+' : '−'}${Math.abs(percent)}%`;
};

/** "+12%", "−8%" or "+0%", rounded to a whole percent; a fall carries a true minus sign. */
export const tileChange = (value: number, previous: number | null): TileChange => {
  if (previous === null) {
    return { kind: 'none' };
  }
  if (previous === 0) {
    return { kind: 'empty' };
  }
  return { kind: 'change', text: formatChangeRatio((value - previous) / previous) };
};

/** A change in a count with its sign: "+3", "−2", "0"; a fall carries a true minus sign. */
export const formatSigned = (change: number): string => {
  const whole = Math.round(change);
  if (whole === 0) {
    return '0';
  }
  return `${whole > 0 ? '+' : '−'}${Math.abs(whole)}`;
};

/** Agent time in hours: "0.4h", "3.2h", "12h"; one decimal under 10 hours, none from there. */
export const formatHours = (secs: number): string => {
  const hours = secs / 3600;
  // 9.95 is where one decimal would round up to "10.0"
  return `${hours >= 9.95 ? Math.round(hours) : hours.toFixed(1)}h`;
};

/** A rate (0 to 1) as a percentage: "88%", with a decimal under 10% ("4.2%"); a rate of 0 is "0%". */
export const formatRate = (rate: number): string => {
  const percent = rate * 100;
  // 9.95 is where one decimal would round up to "10.0"
  return `${percent > 0 && percent < 9.95 ? percent.toFixed(1) : Math.round(percent)}%`;
};

/** Milliseconds: "640 ms", "1.5 s", "12 s". */
export const formatMs = (ms: number): string => {
  // 999.5 and 9,950 are where "1000 ms" and "10.0 s" would be written
  if (ms < 999.5) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(ms >= 9_950 ? 0 : 1)} s`;
};

/**
 * The time of one call or run, in milliseconds: "640 ms", "1.5 s", "12 s", and from a minute on as
 * agent time ("1m 5s", "14m", "2h 7m"). 59.5 s is where "60 s" would be written.
 */
export const formatTd = (ms: number): string =>
  ms >= 59_500 ? formatUsageSecs(ms / 1000) : formatMs(ms);

/** Estimated dollars: "$0.004" under a dollar, "$1.24" from a dollar up; 0.9995 is where "$1.000" would be written. */
export const formatUsd = (dollars: number): string =>
  Math.round(dollars * 1000) / 1000 < 1 ? `$${dollars.toFixed(3)}` : `$${dollars.toFixed(2)}`;

/** A count with thousands separators: "1,204". */
export const formatCount = (count: number): string => Math.round(count).toLocaleString('en-US');

/**
 * The change of a figure that can be missing (a rate over nothing, a median of nothing) on the range
 * before: in whole percentage points for a rate ("+3 pts", "−1 pts"; rates are 0 to 1) or in percent
 * for an amount. `earlier` is whether the range has an earlier one at all (all time has none); a
 * figure missing in either range has no change to show.
 */
export const figureChange = (
  value: number | null,
  previous: number | null,
  earlier: boolean,
  unit: 'points' | 'percent',
): TileChange => {
  if (!earlier) {
    return { kind: 'none' };
  }
  if (value === null || previous === null) {
    return { kind: 'empty' };
  }
  if (unit === 'percent') {
    return tileChange(value, previous);
  }
  const points = Math.round((value - previous) * 100);
  return { kind: 'change', text: `${points >= 0 ? '+' : '−'}${Math.abs(points)} pts` };
};

const clock = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));

const weekday = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(new Date(iso));

/** "14:00" in the user's time zone. */
export const timeOfDay = (iso: string, timeZone: string): string => clock(iso, timeZone);

/** "Mo 9": a day along a chart's bottom edge, in the user's time zone. */
export const shortDay = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone).slice(0, 2)} ${new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric' }).format(new Date(iso))}`;

/** "Fri 15:00" in the user's time zone. */
export const dayAndTime = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone)} ${clock(iso, timeZone)}`;

/** "Monday 00:00" in the user's time zone. */
export const weekdayAndTime = (iso: string, timeZone: string): string =>
  `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long' }).format(new Date(iso))} ${clock(iso, timeZone)}`;

/** "11 Nov" in the user's time zone. */
export const dayMonth = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }).format(
    new Date(iso),
  );

/** "Mon 9 Nov" in the user's time zone. */
export const weekdayDayMonth = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone)} ${dayMonth(iso, timeZone)}`;

const localDate = (time: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(time));

/** The calendar date before `date` ("2026-03-30" gives "2026-03-29"), whatever the length of the day between. */
const dayBefore = (date: string): string => {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
};

/** "Mon 9 Nov 00:00" in the user's time zone. */
export const dayDateTime = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone)} ${dayMonth(iso, timeZone)} ${clock(iso, timeZone)}`;

/** When a run started: "Today 14:02", "Yesterday 09:15", "Wed 4 Nov 09:00", in the user's zone. */
export const runTime = (iso: string, timeZone: string, now: number): string => {
  const day = localDate(Date.parse(iso), timeZone);
  if (day === localDate(now, timeZone)) {
    return `Today ${clock(iso, timeZone)}`;
  }
  if (day === dayBefore(localDate(now, timeZone))) {
    return `Yesterday ${clock(iso, timeZone)}`;
  }
  return dayDateTime(iso, timeZone);
};

/**
 * What a tile compares with, after "on": "yesterday to 15:00", "last week to Fri 15:00", "the
 * week before". Empty for all time, which compares with nothing.
 */
export const compareLabel = (range: UsageRange, timeZone: string): string => {
  if (range.previous === null) {
    return '';
  }
  const kinds: Record<UsageRangeName, string> = {
    today: `yesterday to ${clock(range.previous.to, timeZone)}`,
    week: `last week to ${dayAndTime(range.previous.to, timeZone)}`,
    last: 'the week before',
    all: '',
  };
  return kinds[range.name];
};

/** The range as a phrase after "in" or on its own: "today", "this week", "last week", "all time". */
export const rangeWords: Readonly<Record<UsageRangeName, string>> = {
  today: 'today',
  week: 'this week',
  last: 'last week',
  all: 'since the hub started counting',
};

export const rangeLabels: Readonly<Record<UsageRangeName, string>> = {
  today: 'Today',
  week: 'This week',
  last: 'Last week',
  all: 'All time',
};

export type ChipTone = 'neutral' | 'accent' | 'ok' | 'warn';

export interface StatusChip {
  readonly label: string;
  readonly tone: ChipTone;
  /** Agents are at work on it: the chip carries the live dot. */
  readonly live: boolean;
  readonly tip?: string;
}

/**
 * A card's status chip on the Usage page (UsageStats.ts, TaskUsageRow): done is Done, needs review
 * and in review are In review, blocked by the owner is Needs you, and every other status shows its
 * board name.
 */
export const taskStatusChip = (
  status: TaskStatus,
  blockedBy: 'lead' | 'patrick' | null,
): StatusChip => {
  if (status === 'needsReview' || status === 'inReview') {
    return {
      label: 'In review',
      tone: 'accent',
      live: true,
      tip: 'Verifiers are reading the latest round',
    };
  }
  if (status === 'blocked' && blockedBy === 'patrick') {
    return { label: 'Needs you', tone: 'warn', live: false, tip: 'It waits for you to unblock it' };
  }
  return { label: statusLabels[status], tone: 'neutral', live: false };
};

/** A chat's status chip; an idle chat shows none (the hub never ends a session, so there is no "Done"). */
export const chatStatusChip = (status: ChatUsageRow['status']): StatusChip | null => {
  if (status === 'running') {
    return { label: 'Running', tone: 'accent', live: true, tip: 'Agents are working in it now' };
  }
  if (status === 'stopped') {
    return {
      label: 'Stopped',
      tone: 'warn',
      live: false,
      tip: 'You stopped it before it finished',
    };
  }
  return null;
};

/**
 * A plan's status chip (UsageStats.ts, PlanUsageRow): done is Done and anything open is Active; a
 * cancelled or parked plan is neither open nor done, so it shows its board name.
 */
export const planStatusChip = (status: TaskStatus): StatusChip => {
  if (status === 'done') {
    return { label: 'Done', tone: 'neutral', live: false };
  }
  if (status === 'cancelled' || status === 'parked') {
    return { label: statusLabels[status], tone: 'neutral', live: false };
  }
  return { label: 'Active', tone: 'accent', live: false, tip: 'Tasks still open' };
};

/**
 * The chip a run carries for the verification it was: Running while it works, Passed, or its
 * findings. A run that verified nothing, or ended without a verdict, has none.
 */
export const verificationChip = (
  live: boolean,
  verdict: UsageVerification['verdict'],
  findings: number,
): StatusChip | null => {
  if (live && verdict === null) {
    return { label: 'Running', tone: 'accent', live: true };
  }
  if (!isFinishedRun(verdict)) {
    return null;
  }
  if (verdict === 'pass') {
    return { label: 'Passed', tone: 'ok', live: false };
  }
  return {
    label: findings === 0 ? 'Failed' : `${findings} finding${findings === 1 ? '' : 's'}`,
    tone: 'warn',
    live: false,
  };
};
