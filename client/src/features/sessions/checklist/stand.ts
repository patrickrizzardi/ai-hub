import type { ChecklistItem, ChecklistLine } from '@shared/validation/SessionChecklist';

export const STALE_AT_MINUTES = 30;

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

const STALE_CHECKED_STATUSES: ReadonlyArray<ChecklistItem['status']> = ['inProgress', 'inReview'];

export const minutesSince = (isoTime: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - new Date(isoTime).getTime()) / MS_PER_MINUTE));

const spanText = (minutes: number): string =>
  minutes < MINUTES_PER_HOUR ? `${minutes} min` : `${Math.floor(minutes / MINUTES_PER_HOUR)} h`;

const compactSpanText = (minutes: number): string =>
  minutes < MINUTES_PER_HOUR ? `${minutes}m` : `${Math.floor(minutes / MINUTES_PER_HOUR)}h`;

export const agoText = (minutes: number): string =>
  minutes < 1 ? 'just now' : `${spanText(minutes)} ago`;

export interface LineView {
  readonly text: string;
  readonly progress: string | null;
  readonly age: string;
  readonly stale: boolean;
}

export const lineViewOf = (
  item: Pick<ChecklistItem, 'status'>,
  line: ChecklistLine,
  now: Date,
): LineView => {
  const minutes = minutesSince(line.changedAt, now);
  const stale = STALE_CHECKED_STATUSES.includes(item.status) && minutes >= STALE_AT_MINUTES;
  return {
    text: line.text,
    progress: line.progress === null ? null : `${line.progress.done}/${line.progress.total}`,
    age: stale ? `◷ no update for ${spanText(minutes)}` : `· ${agoText(minutes)}`,
    stale,
  };
};

export const hoverText = (item: ChecklistItem, now: Date): string => {
  const parts = [
    item.assignedAgentName ?? 'No agent yet',
    `#${item.id}`,
    STATUS_WORD[item.status] +
      (item.status === 'inProgress'
        ? ` ${compactSpanText(minutesSince(item.statusChangedAt, now))}`
        : ''),
  ];
  return parts.join(' · ');
};

export const lineHoverText = (item: ChecklistItem, now: Date): string | null => {
  if (item.line === null) return null;
  const text = lineTextOf(item, item.line.text);
  if (text === null) return null;
  return `${text} · last changed ${agoText(minutesSince(item.line.changedAt, now))}`;
};

export const STATUS_WORD: Record<ChecklistItem['status'], string> = {
  backlog: 'Backlog',
  queued: 'Queued',
  inProgress: 'Working',
  needsReview: 'Needs review',
  inReview: 'In review',
  done: 'Done',
  blocked: 'Blocked',
  parked: 'Parked',
  cancelled: 'Cancelled',
};

export const waitsOnOwner = (item: Pick<ChecklistItem, 'status' | 'blockedBy'>): boolean =>
  item.status === 'blocked' && item.blockedBy === 'patrick';

export const lineTextOf = (item: ChecklistItem, text: string | null): string | null => {
  if (item.status !== 'blocked') return text;
  const waitsOn = waitsOnOwner(item)
    ? 'Waiting on you'
    : `Waiting on ${item.blockedOnName ?? 'lead'}`;
  return text === null ? waitsOn : `${waitsOn}: ${text}`;
};
