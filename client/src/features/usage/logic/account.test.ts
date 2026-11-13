import type { UsageAccount, UsageRangeName } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { usageKeys, usageQuery } from '../api/queries';
import type { UsageScope } from '../api/queries';
import { accountParamOf, chooseAccount, nothingRan, weekResetLine } from './account';

// Bug: a malformed or partial address value read as an account (so the page asks for an id the
// server refuses), or a real id dropped. Tier: High (parser).
test.each<[string | null, number | null]>([
  [null, null],
  ['', null],
  ['3', 3],
  ['12', 12],
  ['0', null],
  ['-2', null],
  ['2.5', null],
  ['3abc', null],
  [' 3', null],
  ['99999999999999999999', null],
])('accountParamOf(%p) is %p', (word, id) => {
  expect(accountParamOf(word)).toBe(id);
});

const account = (id: number, isDefault: boolean): UsageAccount => ({
  id,
  name: `Account ${id}`,
  isDefault,
  weekResetsAt: null,
});

// Bug: the page opening on an account other than the default, an address naming another user's
// (or a deleted) account kept instead of falling back, or no account chosen when none is the
// default. Tier: High (the choice every figure on the page is counted for).
test.each<[string, ReadonlyArray<UsageAccount>, number | null, number | null]>([
  ['the default with nothing wanted', [account(1, false), account(2, true)], null, 2],
  ['the one the address wants', [account(1, true), account(2, false)], 2, 2],
  ['the default when the wanted one is not listed', [account(1, true), account(2, false)], 9, 1],
  ['the oldest when none is the default', [account(4, false), account(5, false)], null, 4],
  ['none for a user with no account', [], 3, null],
])('chooseAccount picks %s', (_, accounts, wanted, chosen) => {
  expect(chooseAccount(accounts, wanted)?.id ?? null).toBe(chosen);
});

// Bug: the empty state naming the wrong stretch of time, or a dangling "null" with no account.
// Tier: High (formatter).
test.each<[string | null, UsageRangeName, string]>([
  ['VPM Solutions', 'today', 'VPM Solutions ran nothing today.'],
  ['VPM Solutions', 'week', 'VPM Solutions ran nothing this week.'],
  ['Claude', 'last', 'Claude ran nothing last week.'],
  ['Claude', 'all', 'Claude ran nothing yet.'],
  [null, 'today', 'Nothing ran today.'],
])('nothingRan(%p, %p)', (name, range, text) => {
  expect(nothingRan(name, range)).toBe(text);
});

// Bug: the reset shown in UTC instead of the user's zone, or a missing reset shown as a date.
// Tier: High (formatter).
test.each<[string | null, string, string]>([
  ['2026-11-16T00:00:00.000Z', 'UTC', 'Week resets Monday 00:00'],
  ['2026-11-18T18:00:00.000Z', 'Asia/Kolkata', 'Week resets Wednesday 23:30'],
  [null, 'UTC', 'Week is the last 7 days until a run reports its reset'],
])('weekResetLine(%p, %p)', (iso, zone, line) => {
  expect(weekResetLine(iso, zone)).toBe(line);
});

// Bug: two accounts sharing one cache entry, so a switch shows the first account's figures under
// the second's name; or a read for an account that does not name it. Tier: High (the key every
// figure is cached under).
test('each account has its own cache keys and its own query', () => {
  const scope = (accountId: number | null): UsageScope => ({
    accountId,
    range: 'week',
    tz: 'UTC',
    ready: true,
  });
  const keys = (accountId: number | null): Array<string> =>
    [
      usageKeys.summary(scope(accountId)),
      usageKeys.rows('tasks', scope(accountId)),
      usageKeys.agent(7, scope(accountId)),
      usageKeys.detail('chats', 'k', scope(accountId)),
    ].map((key) => JSON.stringify(key));
  const [one, two] = [keys(1), keys(2)];
  for (const [index, key] of one.entries()) {
    expect(key).not.toBe(two[index]);
  }
  expect(usageQuery(scope(2), { lens: 'tasks' })).toBe('lens=tasks&range=week&tz=UTC&accountId=2');
  expect(usageQuery(scope(null))).toBe('range=week&tz=UTC');
});
