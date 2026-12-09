import { expect, test } from 'bun:test';

import type { PullRow } from '@shared/validation/PullList';

import type { ListedPull } from './pullListModel';
import {
  inTab,
  matchesPullSearch,
  PULLS_PER_PAGE,
  pageOf,
  tabCounts,
  whenText,
} from './pullListModel';

const pullRow = (overrides: Partial<PullRow> & { number: number }): PullRow => ({
  title: `Pull request ${overrides.number}`,
  state: 'open',
  draft: false,
  updatedAt: new Date(2026, 11, 9, 12, 0).toISOString(),
  endedAt: null,
  headSha: 'a'.repeat(40),
  htmlUrl: 'https://github.com/chief/shop/pull/1',
  verdict: null,
  driveCount: 0,
  ruleSync: null,
  ...overrides,
});

const listed = (pull: PullRow, projectName = 'Shop'): ListedPull => ({
  projectId: 1,
  projectName,
  projectSlug: 'chief/shop',
  pull,
});

const NOW = new Date(2026, 11, 9, 16, 0);
const at = (day: number, hour: number, minute = 0): string =>
  new Date(2026, 11, day, hour, minute).toISOString();

test('open pull requests are ordered by newest update, merged by newest merge, closed by newest close', () => {
  const rows = [
    listed(pullRow({ number: 1, updatedAt: at(9, 9) })),
    listed(pullRow({ number: 2, updatedAt: at(9, 11) })),
    listed(pullRow({ number: 3, state: 'merged', updatedAt: at(9, 15), endedAt: at(7, 10) })),
    listed(pullRow({ number: 4, state: 'merged', updatedAt: at(2, 15), endedAt: at(8, 10) })),
    listed(pullRow({ number: 5, state: 'closed', updatedAt: at(2, 15), endedAt: at(8, 10) })),
  ];
  expect(inTab(rows, 'open').map(({ pull }) => pull.number)).toEqual([2, 1]);
  expect(inTab(rows, 'merged').map(({ pull }) => pull.number)).toEqual([4, 3]);
  expect(inTab(rows, 'closed').map(({ pull }) => pull.number)).toEqual([5]);
});

test('a merged pull request with no end time is ordered by its update, never dropped', () => {
  const rows = [listed(pullRow({ number: 6, state: 'merged', updatedAt: at(5, 9) }))];
  expect(inTab(rows, 'merged')).toHaveLength(1);
});

test('tab counts keep a draft in Open and count each state once', () => {
  const counts = tabCounts([
    listed(pullRow({ number: 1, draft: true })),
    listed(pullRow({ number: 2, state: 'merged' })),
    listed(pullRow({ number: 3, state: 'closed' })),
    listed(pullRow({ number: 4, state: 'closed' })),
  ]);
  expect(counts).toEqual({ open: 1, merged: 1, closed: 2 });
});

test('the time text names today by clock, yesterday, and older days by date, per state', () => {
  expect(whenText(pullRow({ number: 1, updatedAt: at(9, 14, 52) }), NOW).text).toBe(
    'updated 14:52',
  );
  expect(whenText(pullRow({ number: 1, updatedAt: at(8, 18, 40) }), NOW).text).toBe(
    'yesterday 18:40',
  );
  expect(whenText(pullRow({ number: 1, updatedAt: at(3, 9) }), NOW).text).toBe('updated 3 Dec');
  expect(
    whenText(
      pullRow({ number: 2, state: 'merged', updatedAt: at(9, 13), endedAt: at(9, 12, 30) }),
      NOW,
    ).text,
  ).toBe('merged 12:30');
  expect(
    whenText(pullRow({ number: 2, state: 'merged', updatedAt: at(9, 13), endedAt: at(8, 12) }), NOW)
      .text,
  ).toBe('merged yesterday');
  expect(
    whenText(pullRow({ number: 3, state: 'closed', updatedAt: at(9, 13), endedAt: at(2, 8) }), NOW)
      .text,
  ).toBe('closed 2 Dec');
});

test('an open pull request whose verdict is for an older head reads "new push" and is flagged', () => {
  const when = whenText(
    pullRow({
      number: 7,
      updatedAt: at(2, 9),
      verdict: {
        kind: 'wouldAutoMerge',
        headSha: 'b'.repeat(40),
        computedAt: at(1, 9),
        onOlderHead: true,
      },
    }),
    NOW,
  );
  expect(when).toEqual({ text: 'new push 2 Dec', newPush: true });
});

test('a merged pull request never reads "new push", whatever its verdict says', () => {
  const when = whenText(
    pullRow({
      number: 8,
      state: 'merged',
      updatedAt: at(2, 9),
      endedAt: at(2, 9),
      verdict: {
        kind: 'needsChief',
        headSha: 'b'.repeat(40),
        computedAt: at(1, 9),
        onOlderHead: true,
      },
    }),
    NOW,
  );
  expect(when.newPush).toBe(false);
});

test('search finds a pull request by title, number, project name and rule name', () => {
  const agentPull = listed(pullRow({ number: 214, title: 'Streak freeze' }), 'Thrively');
  const syncPull = listed(
    pullRow({
      number: 215,
      ruleSync: {
        rules: ['git-protocol', 'running-checks'],
        filesUrl: 'https://example.test/files',
      },
    }),
  );
  expect(matchesPullSearch(agentPull, 'freeze')).toBe(true);
  expect(matchesPullSearch(agentPull, '#214')).toBe(true);
  expect(matchesPullSearch(agentPull, 'thriv')).toBe(true);
  expect(matchesPullSearch(agentPull, 'calendar')).toBe(false);
  expect(matchesPullSearch(syncPull, 'running-checks')).toBe(true);
  expect(matchesPullSearch(syncPull, '')).toBe(true);
});

test('paging shows ten at a time, clamps a page past the end and counts the rows shown', () => {
  const rows = Array.from({ length: 23 }, (_, index) => listed(pullRow({ number: index + 1 })));
  const first = pageOf(rows, 1);
  expect(first.rows).toHaveLength(PULLS_PER_PAGE);
  expect([first.firstShown, first.lastShown, first.total, first.pageCount]).toEqual([1, 10, 23, 3]);
  const last = pageOf(rows, 99);
  expect([last.page, last.firstShown, last.lastShown]).toEqual([3, 21, 23]);
  const none = pageOf([], 1);
  expect([none.firstShown, none.lastShown, none.pageCount]).toEqual([0, 0, 1]);
});
