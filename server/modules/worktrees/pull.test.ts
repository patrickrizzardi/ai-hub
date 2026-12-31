import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type Worktree from '../../database/models/Worktree';
import { startFakeGithub } from '../../test/fakeGithub';
import * as realClient from '../github/client';

const github = startFakeGithub();
await mock.module('../github/client', () => ({
  ...realClient,
  githubApi: realClient.createGithubApi(github.url),
}));
const { pullOfWorktree } = await import('./pull');

afterAll(async () => {
  await github.stop();
});

const WORKTREE_MADE = new Date('2026-06-01T00:00:00Z');
const BEFORE_WORKTREE = '2026-01-01T00:00:00Z';
const AFTER_WORKTREE = '2026-07-01T00:00:00Z';
const BRANCH = 'fix/shared-branch';
const HEAD_OF_PULL = 'a'.repeat(40);

type RowFields = Pick<Worktree, 'branch' | 'prNumber' | 'startSha' | 'createdAt'>;

const rowOf = (overrides: Partial<RowFields> = {}): RowFields => ({
  branch: BRANCH,
  prNumber: null,
  startSha: HEAD_OF_PULL,
  createdAt: WORKTREE_MADE,
  ...overrides,
});

interface PullFixture {
  number: number;
  state: 'open' | 'closed';
  merged_at?: string;
  created_at: string;
  head: { ref: string; sha: string };
  base: { ref: string };
}

const pullFixture = (overrides: Partial<PullFixture> = {}): PullFixture => ({
  number: 30,
  state: 'open',
  created_at: BEFORE_WORKTREE,
  head: { ref: BRANCH, sha: HEAD_OF_PULL },
  base: { ref: 'main' },
  ...overrides,
});

let slug = '';
let repositories = 0;

beforeEach(() => {
  repositories += 1;
  slug = `owner/repo-${repositories}`;
});

const githubHolds = (listed: Array<PullFixture>, byNumber: Array<PullFixture> = []): void => {
  const head = encodeURIComponent(`owner:${BRANCH}`);
  github.route('GET', `/repos/${slug}/pulls?state=all&per_page=100&head=${head}`, { body: listed });
  for (const pull of byNumber) {
    github.route('GET', `/repos/${slug}/pulls/${pull.number}`, { body: pull });
  }
};

const pullNumberOf = async (row: RowFields): Promise<number | null> =>
  (await pullOfWorktree('token', slug, row))?.number ?? null;

describe('an open pull request not recorded on the worktree', () => {
  test.each([
    ['the worktree started at its head', HEAD_OF_PULL],
    ['the row has no starting commit', null],
  ])(
    "High: is taken when %s (bug, one row each: a worktree that picked up an existing GitHub branch starts at the pull request's head, and was told its branch had no pull request until it pushed a new commit; a row with no recorded starting commit (a create cut short) refusing an open pull request of its branch)",
    async (_what, startSha) => {
      githubHolds([pullFixture()]);
      expect(await pullNumberOf(rowOf({ startSha }))).toBe(30);
    },
  );

  test('High: is taken over a newer closed one of the same head branch (bug: a newer closed pull request of the same head branch (another base) hiding an older open one, so pr_update and pr_merge found none)', async () => {
    githubHolds([
      pullFixture({
        number: 31,
        state: 'closed',
        created_at: AFTER_WORKTREE,
        base: { ref: 'develop' },
      }),
      pullFixture({ number: 30 }),
    ]);
    expect(await pullNumberOf(rowOf())).toBe(30);
  });
});

describe('a pull request recorded on the worktree', () => {
  test('High: is taken whatever its state or age', async () => {
    const mergedEarlier = pullFixture({ number: 12, state: 'closed', merged_at: BEFORE_WORKTREE });
    githubHolds([], [mergedEarlier]);
    expect(await pullNumberOf(rowOf({ prNumber: 12 }))).toBe(12);
  });
});

describe('a closed or merged pull request not recorded on the worktree', () => {
  test.each<[string, Partial<PullFixture>]>([
    ['merged', { state: 'closed', merged_at: BEFORE_WORKTREE }],
    ['closed unmerged', { state: 'closed' }],
  ])(
    'High: %s before the worktree was made is not its own (bug: a reused branch name taking the merged pull request an earlier worktree of that name left, so the worktree is removed as merged)',
    async (_name, overrides) => {
      githubHolds([pullFixture(overrides)]);
      expect(await pullNumberOf(rowOf())).toBeNull();
    },
  );

  test.each<[string, Partial<PullFixture>]>([
    ['merged', { state: 'closed', merged_at: AFTER_WORKTREE }],
    ['closed unmerged', { state: 'closed' }],
  ])('High: %s after the worktree was made is its own', async (_name, overrides) => {
    githubHolds([pullFixture({ ...overrides, created_at: AFTER_WORKTREE })]);
    expect(await pullNumberOf(rowOf())).toBe(30);
  });
});

describe('a branch with no pull request', () => {
  test('High: has none', async () => {
    githubHolds([]);
    expect(await pullNumberOf(rowOf())).toBeNull();
  });
});
