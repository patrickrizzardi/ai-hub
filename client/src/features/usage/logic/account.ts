import type { UsageAccount, UsageRangeName } from '@shared/validation/UsageStats';

import { weekdayAndTime } from './format';

export const idParamOf = (word: string | null): number | null => {
  if (word === null || !/^[1-9]\d*$/.test(word)) {
    return null;
  }
  const id = Number(word);
  return Number.isSafeInteger(id) ? id : null;
};

export const accountParamOf = idParamOf;

export const chooseAccount = (
  accounts: ReadonlyArray<UsageAccount>,
  wanted: number | null,
): UsageAccount | null =>
  accounts.find((account) => account.id === wanted) ??
  accounts.find((account) => account.isDefault) ??
  accounts[0] ??
  null;

const ranNothingIn: Readonly<Record<UsageRangeName, string>> = {
  today: 'today',
  week: 'this week',
  last: 'last week',
  all: 'yet',
};

export const nothingRan = (name: string | null, range: UsageRangeName): string =>
  `${name ?? 'Nothing'}${name === null ? ' ran' : ' ran nothing'} ${ranNothingIn[range]}.`;

export const weekResetLine = (weekResetsAt: string | null, timeZone: string): string =>
  weekResetsAt === null
    ? 'Week is the last 7 days until a run reports its reset'
    : `Week resets ${weekdayAndTime(weekResetsAt, timeZone)}`;
