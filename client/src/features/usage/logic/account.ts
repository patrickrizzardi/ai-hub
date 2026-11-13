import type { UsageAccount, UsageRangeName } from '@shared/validation/UsageStats';

import { weekdayAndTime } from './format';

/*
 * Which Claude account the Usage page shows (shared/validation/UsageStats.ts, "The account"): the
 * one the address names, else the default, and the words the page uses for it.
 */

/** The id an address parameter names (`account=12`, `agent=7`): digits only, or null for anything else. */
export const idParamOf = (word: string | null): number | null => {
  if (word === null || !/^[1-9]\d*$/.test(word)) {
    return null;
  }
  const id = Number(word);
  return Number.isSafeInteger(id) ? id : null;
};

/** The account id in the address (`account=12`), or null when it names none or something else. */
export const accountParamOf = idParamOf;

/**
 * The account in view: the one the address wants when it is one of the user's, else the default,
 * else the oldest; null for a user with no account.
 */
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

/** The list's line when the account ran nothing in the range: "VPM Solutions ran nothing today." */
export const nothingRan = (name: string | null, range: UsageRangeName): string =>
  `${name ?? 'Nothing'}${name === null ? ' ran' : ' ran nothing'} ${ranNothingIn[range]}.`;

/** The account line's reset: "Week resets Monday 00:00", or the stand-in week with no reset known. */
export const weekResetLine = (weekResetsAt: string | null, timeZone: string): string =>
  weekResetsAt === null
    ? 'Week is the last 7 days until a run reports its reset'
    : `Week resets ${weekdayAndTime(weekResetsAt, timeZone)}`;
