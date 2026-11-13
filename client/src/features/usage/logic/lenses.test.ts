import type { ChatUsageRow, TaskUsageRow, UsageTotals } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { assembleLens, chatSpec, taskSpec } from './lenses';

const task = (key: string, over: Partial<TaskUsageRow> = {}): TaskUsageRow => ({
  key,
  name: `Task ${key}`,
  runs: 1,
  tokens: 1_000,
  secs: 60,
  costMicros: 10_000,
  plan: 'Usage page',
  rounds: 1,
  findings: 0,
  worker: 'executor',
  status: 'inProgress',
  blockedBy: null,
  ...over,
});

const chat = (key: string, over: Partial<ChatUsageRow> = {}): ChatUsageRow => ({
  key,
  name: `Chat ${key}`,
  runs: 1,
  tokens: 1_000,
  secs: 60,
  costMicros: 10_000,
  subAgents: 0,
  sequence: null,
  status: 'idle',
  ...over,
});

const outside: UsageTotals = { runs: 3, tokens: 500, secs: 30, costMicros: 5_000 };
const none: UsageTotals = { runs: 0, tokens: 0, secs: 0, costMicros: 0 };
const byTokens = { key: 'tokens', direction: 'desc' } as const;

const tasks = [
  task('a', { tokens: 9_000, status: 'done', rounds: 4, plan: 'Zed' }),
  task('b', { tokens: 5_000, status: 'blocked', blockedBy: 'patrick', plan: null }),
  task('c', { tokens: 7_000, status: 'inReview', rounds: 3, plan: 'Alpha' }),
  task('d', { tokens: 1_000, status: 'blocked', blockedBy: 'lead', plan: 'Alpha' }),
];

const keys = (rows: ReadonlyArray<{ key: string }>): string => rows.map((row) => row.key).join('');

// Medium tier (row assembly, the sort and filter of three lenses): a wrong chip, search or order shows the user figures that do not add up
// to the Tokens tile, or hides the row they are looking for. Catches: the outside row surviving a
// filter or search (so the column no longer matches what is listed), a missing figure sorting first,
// and a chip counting only what the search left.
test.each([
  ['most tokens first by default', byTokens, 'all', '', 'acbd'],
  ['text column A to Z', { key: 'name', direction: 'asc' }, 'all', '', 'abcd'],
  ['a missing plan sorts last ascending', { key: 'plan', direction: 'asc' }, 'all', '', 'cdab'],
  ['a missing plan sorts last descending', { key: 'plan', direction: 'desc' }, 'all', '', 'acdb'],
  ['Done chip', byTokens, 'done', '', 'a'],
  ['In review chip', byTokens, 'review', '', 'c'],
  ['Needs you is blocked by you, not by the lead', byTokens, 'needsYou', '', 'b'],
  ['3 or more rounds', byTokens, 'rounds3', '', 'ac'],
  ['search matches the plan name too', byTokens, 'all', 'alpha', 'cd'],
  ['search and chip together', byTokens, 'done', 'task b', ''],
] as const)('tasks: %s', (_name, sort, filter, query, expected) => {
  const shown = assembleLens(taskSpec, tasks, outside, { sort, filter, query });
  expect(keys(shown.rows)).toBe(expected);
});

test('the outside row shows only with no chip and no search, and only when something ran outside', () => {
  const view = { sort: byTokens, filter: 'all', query: '' };
  expect(assembleLens(taskSpec, tasks, outside, view).outside).toEqual(outside);
  expect(assembleLens(taskSpec, tasks, outside, { ...view, filter: 'done' }).outside).toBeNull();
  expect(assembleLens(taskSpec, tasks, outside, { ...view, query: 'task' }).outside).toBeNull();
  expect(assembleLens(taskSpec, tasks, none, view).outside).toBeNull();
  // ordering the column never moves it: it is not one of the rows
  const reversed = assembleLens(taskSpec, tasks, outside, {
    ...view,
    sort: { key: 'tokens', direction: 'asc' },
  });
  expect(reversed.outside).toEqual(outside);
});

test('chip counts cover every row of the range, whatever the search keeps', () => {
  const shown = assembleLens(taskSpec, tasks, outside, {
    sort: byTokens,
    filter: 'all',
    query: 'zzz',
  });
  expect(shown.rows).toEqual([]);
  expect(shown.counts).toEqual({ all: 4, done: 1, review: 1, needsYou: 1, rounds3: 2 });
});

test('chats: planning is a chat with a sequence, and an idle chat sorts last by status', () => {
  const chats = [
    chat('a', { sequence: 'rapid', status: 'running', tokens: 3 }),
    chat('b', { status: 'idle', tokens: 2 }),
    chat('c', { status: 'stopped', tokens: 1 }),
  ];
  const view = { sort: byTokens, filter: 'all', query: '' };
  expect(keys(assembleLens(chatSpec, chats, outside, { ...view, filter: 'planning' }).rows)).toBe(
    'a',
  );
  expect(keys(assembleLens(chatSpec, chats, outside, { ...view, filter: 'other' }).rows)).toBe(
    'bc',
  );
  expect(keys(assembleLens(chatSpec, chats, outside, { ...view, filter: 'running' }).rows)).toBe(
    'a',
  );
  const byStatus = { key: 'status', direction: 'asc' } as const;
  expect(keys(assembleLens(chatSpec, chats, outside, { ...view, sort: byStatus }).rows)).toBe(
    'acb',
  );
});
