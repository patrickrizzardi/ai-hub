import type { PullRow } from '@shared/validation/PullList';

import { clamp } from '@/lib/clamp';
import { pad } from '@/lib/duration';

import { matchesSearch } from '../../library/logic/libraryLists';

export const pullTabs = ['open', 'merged', 'closed'] as const;

export type PullTab = (typeof pullTabs)[number];

export const tabNouns: Record<PullTab, string> = {
  open: 'Open pull requests',
  merged: 'Merged pull requests',
  closed: 'Pull requests closed without merging',
};

export const PULLS_PER_PAGE = 10;

export const cutNoticeOf = (
  tab: PullTab,
  cutProjectNames: ReadonlyArray<string>,
): string | null => {
  if (tab === 'open' || cutProjectNames.length === 0) {
    return null;
  }
  const names =
    cutProjectNames.length < 2
      ? cutProjectNames.join('')
      : `${cutProjectNames.slice(0, -1).join(', ')} and ${cutProjectNames.at(-1)}`;
  return `${names} ${cutProjectNames.length < 2 ? 'has' : 'have'} more merged and closed pull requests than GitHub lists at once, so the oldest are not shown. Open pull requests are always shown in full.`;
};

export interface ListedPull {
  readonly projectId: number;
  readonly projectName: string;
  readonly projectSlug: string | null;
  readonly pull: PullRow;
}

export const tabOf = (pull: PullRow): PullTab => pull.state;

export const tabCounts = (listed: ReadonlyArray<ListedPull>): Record<PullTab, number> => {
  const counts: Record<PullTab, number> = { open: 0, merged: 0, closed: 0 };
  for (const { pull } of listed) {
    counts[tabOf(pull)] += 1;
  }
  return counts;
};

export const orderTime = (pull: PullRow): number =>
  Date.parse(pull.state === 'open' ? pull.updatedAt : (pull.endedAt ?? pull.updatedAt));

export const inTab = (listed: ReadonlyArray<ListedPull>, tab: PullTab): Array<ListedPull> =>
  listed
    .filter(({ pull }) => tabOf(pull) === tab)
    .sort((left, right) => orderTime(right.pull) - orderTime(left.pull));

export const matchesPullSearch = (listed: ListedPull, query: string): boolean =>
  matchesSearch(
    query,
    { id: listed.pull.number },
    listed.pull.title,
    listed.projectName,
    ...(listed.pull.ruleSync?.rules ?? []),
  );

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const clockOf = (moment: Date): string =>
  `${pad(moment.getHours())}:${pad(moment.getMinutes())}`;

const dayOf = (moment: Date): string => `${moment.getDate()} ${MONTHS[moment.getMonth()]}`;

const daysBetween = (moment: Date, now: Date): number => {
  const startOfMoment = new Date(moment.getFullYear(), moment.getMonth(), moment.getDate());
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((startOfNow.getTime() - startOfMoment.getTime()) / 86_400_000);
};

const verbOf = (pull: PullRow): string => {
  if (pull.state === 'open') {
    return 'updated';
  }
  return pull.state;
};

export interface WhenText {
  readonly text: string;
  readonly newPush: boolean;
}

export const whenText = (pull: PullRow, now: Date): WhenText => {
  const moment = new Date(
    pull.state === 'open' ? pull.updatedAt : (pull.endedAt ?? pull.updatedAt),
  );
  if (pull.state === 'open' && pull.verdict?.onOlderHead === true) {
    return { text: `new push ${dayOf(moment)}`, newPush: true };
  }
  const daysAgo = daysBetween(moment, now);
  if (daysAgo <= 0) {
    return { text: `${verbOf(pull)} ${clockOf(moment)}`, newPush: false };
  }
  if (daysAgo === 1) {
    return {
      text: pull.state === 'open' ? `yesterday ${clockOf(moment)}` : `${verbOf(pull)} yesterday`,
      newPush: false,
    };
  }
  return { text: `${verbOf(pull)} ${dayOf(moment)}`, newPush: false };
};

export interface PullPage {
  readonly rows: Array<ListedPull>;
  readonly page: number;
  readonly pageCount: number;
  readonly firstShown: number;
  readonly lastShown: number;
  readonly total: number;
}

export const pageOf = (rows: ReadonlyArray<ListedPull>, requestedPage: number): PullPage => {
  const pageCount = Math.max(1, Math.ceil(rows.length / PULLS_PER_PAGE));
  const page = clamp(requestedPage, 1, pageCount);
  const start = (page - 1) * PULLS_PER_PAGE;
  const shown = rows.slice(start, start + PULLS_PER_PAGE);
  return {
    rows: shown,
    page,
    pageCount,
    firstShown: shown.length === 0 ? 0 : start + 1,
    lastShown: start + shown.length,
    total: rows.length,
  };
};
