import { plural } from '@/lib/words';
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

export const formatUsageTokens = (count: number): string => {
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

export const formatTokensTenths = (count: number): string =>
  count >= 999.5 && count < 9_950 ? `${(count / 1e3).toFixed(1)}k` : formatUsageTokens(count);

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

export const formatPerPercent = (tokens: number): string =>
  tokens >= 999_500 ? `${(tokens / 1e6).toFixed(1)}M` : formatUsageTokens(tokens);

export const tokensPerPercentOf = (week: WeekReport | null): number | null =>
  week !== null && week.percent > 0 ? week.tokens / week.percent : null;

export const weekSharePercent = (tokens: number, week: WeekReport | null): number | null =>
  week === null ? null : (week.percent * tokens) / week.tokens;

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

export type TileChange =
  | { readonly kind: 'none' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'change'; readonly text: string }
  | { readonly kind: 'plain'; readonly text: string; readonly dim?: boolean };

export const formatChangeRatio = (ratio: number): string => {
  const percent = Math.round(ratio * 100);
  return `${percent >= 0 ? '+' : '−'}${Math.abs(percent)}%`;
};

export const tileChange = (value: number, previous: number | null): TileChange => {
  if (previous === null) {
    return { kind: 'none' };
  }
  if (previous === 0) {
    return { kind: 'empty' };
  }
  return { kind: 'change', text: formatChangeRatio((value - previous) / previous) };
};

export const formatSigned = (change: number): string => {
  const whole = Math.round(change);
  if (whole === 0) {
    return '0';
  }
  return `${whole > 0 ? '+' : '−'}${Math.abs(whole)}`;
};

export const formatHours = (secs: number): string => {
  const hours = secs / 3600;
  return `${hours >= 9.95 ? Math.round(hours) : hours.toFixed(1)}h`;
};

export const formatRate = (rate: number): string => {
  const percent = rate * 100;
  return `${percent > 0 && percent < 9.95 ? percent.toFixed(1) : Math.round(percent)}%`;
};

export const formatMs = (ms: number): string => {
  if (ms < 999.5) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(ms >= 9_950 ? 0 : 1)} s`;
};

export const formatTd = (ms: number): string =>
  ms >= 59_500 ? formatUsageSecs(ms / 1000) : formatMs(ms);

export const formatUsd = (dollars: number): string =>
  Math.round(dollars * 1000) / 1000 < 1 ? `$${dollars.toFixed(3)}` : `$${dollars.toFixed(2)}`;

export const formatCount = (count: number): string => Math.round(count).toLocaleString('en-US');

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

export const timeOfDay = (iso: string, timeZone: string): string => clock(iso, timeZone);

export const shortDay = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone).slice(0, 2)} ${new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric' }).format(new Date(iso))}`;

export const dayAndTime = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone)} ${clock(iso, timeZone)}`;

export const weekdayAndTime = (iso: string, timeZone: string): string =>
  `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long' }).format(new Date(iso))} ${clock(iso, timeZone)}`;

export const dayMonth = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }).format(
    new Date(iso),
  );

export const weekdayDayMonth = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone)} ${dayMonth(iso, timeZone)}`;

const localDate = (time: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(time));

const dayBefore = (date: string): string => {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
};

export const dayDateTime = (iso: string, timeZone: string): string =>
  `${weekday(iso, timeZone)} ${dayMonth(iso, timeZone)} ${clock(iso, timeZone)}`;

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
  readonly live: boolean;
  readonly tip?: string;
}

export const taskStatusChip = (
  status: TaskStatus,
  blockedBy: 'lead' | 'owner' | null,
): StatusChip => {
  if (status === 'needsReview' || status === 'inReview') {
    return {
      label: 'In review',
      tone: 'accent',
      live: true,
      tip: 'Verifiers are reading the latest round',
    };
  }
  if (status === 'blocked' && blockedBy === 'owner') {
    return { label: 'Needs you', tone: 'warn', live: false, tip: 'It waits for you to unblock it' };
  }
  return { label: statusLabels[status], tone: 'neutral', live: false };
};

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

export const planStatusChip = (status: TaskStatus): StatusChip => {
  if (status === 'done') {
    return { label: 'Done', tone: 'neutral', live: false };
  }
  if (status === 'cancelled' || status === 'parked') {
    return { label: statusLabels[status], tone: 'neutral', live: false };
  }
  return { label: 'Active', tone: 'accent', live: false, tip: 'Tasks still open' };
};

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
    label: findings === 0 ? 'Failed' : plural(findings, 'finding'),
    tone: 'warn',
    live: false,
  };
};
