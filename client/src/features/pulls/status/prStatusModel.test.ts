import { expect, test } from 'bun:test';

import type { MergeApproval } from '@shared/validation/Project';
import type { PullRow } from '@shared/validation/PullList';

import {
  ciMarkOf,
  filterCountsOf,
  hiddenOpenOf,
  hubChipOf,
  inFilter,
  isReadyToMerge,
  proofMarkOf,
  syncCueOf,
  updatedTextOf,
} from './prStatusModel';
import type { HubChipKind } from './prStatusModel';

const HEAD = 'a'.repeat(40);

const passedCi: PullRow['ci'] = {
  status: 'pass',
  passed: 7,
  failed: 0,
  pending: 0,
  skipped: 0,
  headSha: HEAD,
  failedChecks: [],
};

const pullRow = (overrides: Partial<PullRow> & { number: number }): PullRow => ({
  title: `Pull request ${overrides.number}`,
  state: 'open',
  draft: false,
  updatedAt: '2026-12-24T10:00:00.000Z',
  endedAt: null,
  headSha: HEAD,
  headRef: 'feature',
  baseRef: 'main',
  htmlUrl: 'https://github.com/chief/shop/pull/1',
  ci: passedCi,
  syncedAt: '2026-12-24T10:00:00.000Z',
  proof: { driven: 2, total: 2 },
  holdReason: null,
  openedBy: null,
  verdict: {
    kind: 'wouldAutoMerge',
    headSha: HEAD,
    computedAt: '2026-12-24T10:00:00.000Z',
    onOlderHead: false,
  },
  driveCount: 2,
  ruleSync: null,
  ...overrides,
});

const verdictOf = (
  kind: 'needsChief' | 'wouldAutoMerge' | 'noProof' | 'notReady',
): PullRow['verdict'] => ({
  kind,
  headSha: HEAD,
  computedAt: '2026-12-24T10:00:00.000Z',
  onOlderHead: false,
});

const chipCases: ReadonlyArray<
  [string, Partial<PullRow>, MergeApproval | null, HubChipKind | null]
> = [
  ['merged: GitHub says it, no chip', { state: 'merged' }, 'gated', null],
  ['closed: no chip', { state: 'closed' }, 'gated', null],
  [
    'draft beats a failed CI',
    { draft: true, ci: { ...passedCi, status: 'fail', failed: 1 } },
    'gated',
    'draft',
  ],
  [
    'failed CI beats missing proof',
    { ci: { ...passedCi, status: 'fail', failed: 2 }, proof: { driven: 0, total: 1 } },
    'gated',
    'heldCi',
  ],
  ['missing proof counts', { proof: { driven: 1, total: 3 } }, 'gated', 'heldProof'],
  [
    'a noProof verdict with complete proof',
    { verdict: verdictOf('noProof') },
    'gated',
    'heldProof',
  ],
  ['a hold GitHub refused', { holdReason: 'branch protection' }, 'gated', 'heldRefused'],
  ['project not ready', { verdict: verdictOf('notReady') }, 'gated', 'waitsNotReady'],
  ['no verdict stored', { verdict: null }, 'gated', 'notJudged'],
  [
    'verdict for an older head',
    { verdict: { ...verdictOf('wouldAutoMerge')!, onOlderHead: true } },
    'gated',
    'judgingPush',
  ],
  [
    'CI counts of an older head',
    { ci: { ...passedCi, headSha: 'b'.repeat(40) } },
    'gated',
    'mergesAfterCi',
  ],
  [
    'CI still running',
    { ci: { ...passedCi, status: 'pending', pending: 3 } },
    'gated',
    'mergesAfterCi',
  ],
  ['a one-way door needs approval', { verdict: verdictOf('needsChief') }, 'gated', 'needsYou'],
  [
    'a one-way door under never ask merges itself',
    { verdict: verdictOf('needsChief') },
    'never',
    'merging',
  ],
  ['always ask waits for you on a green PR', {}, 'always', 'needsYou'],
  ['all green', {}, 'gated', 'merging'],
];

test.each(chipCases)(
  'High: a wrong hub chip says Merging on a held pull request, or contradicts GitHub: %s',
  (_name, overrides, merge, expected) => {
    expect(hubChipOf(pullRow({ number: 1, ...overrides }), merge)).toBe(expected);
  },
);

test('High: Ready to merge lists a held, draft or running-CI pull request, or one whose CI counts are for an older head', () => {
  const pulls = [
    pullRow({ number: 1 }),
    pullRow({ number: 2, verdict: verdictOf('needsChief') }),
    pullRow({ number: 3, draft: true }),
    pullRow({ number: 4, ci: { ...passedCi, status: 'fail', failed: 1 } }),
    pullRow({ number: 5, ci: { ...passedCi, status: 'pending', pending: 2 } }),
    pullRow({ number: 6, ci: { ...passedCi, headSha: 'b'.repeat(40) } }),
    pullRow({ number: 7, state: 'merged' }),
  ];
  const mergeOf = (): MergeApproval => 'gated';
  expect(inFilter(pulls, 'ready', mergeOf).map((pull) => pull.number)).toEqual([1, 2]);
  expect(inFilter(pulls, 'open', mergeOf)).toHaveLength(6);
  expect(inFilter(pulls, 'merged', mergeOf).map((pull) => pull.number)).toEqual([7]);
  expect(filterCountsOf(pulls, mergeOf)).toEqual({ ready: 2, open: 6, merged: 1 });
  expect(isReadyToMerge(pullRow({ number: 8, ci: { ...passedCi, status: 'none' } }), 'gated')).toBe(
    false,
  );
});

test('High: the dashed line hides pull requests silently, or names a count that disagrees with the list', () => {
  const mergeOf = (): MergeApproval => 'gated';
  const pulls = [
    pullRow({ number: 1 }),
    pullRow({ number: 2, draft: true }),
    pullRow({ number: 3, draft: true }),
    pullRow({ number: 4, ci: { ...passedCi, status: 'fail', failed: 1 } }),
    pullRow({ number: 5, proof: { driven: 0, total: 2 } }),
    pullRow({ number: 6, state: 'merged' }),
  ];
  expect(hiddenOpenOf(pulls, mergeOf)?.sentence).toBe(
    '4 more open, not ready: 2 drafts, 2 held or waiting on CI.',
  );
  expect(hiddenOpenOf(pulls.slice(1), mergeOf)?.sentence).toBe(
    '4 open, none ready: 2 drafts, 2 held or waiting on CI.',
  );
  expect(hiddenOpenOf([pullRow({ number: 1 })], mergeOf)).toBeNull();
});

test('High: a CI or proof mark that reads a passing check as failed, or old counts as the new head’s', () => {
  expect(ciMarkOf(pullRow({ number: 1 }))).toMatchObject({ tone: 'pass', label: 'CI 7/7' });
  expect(
    ciMarkOf(pullRow({ number: 1, ci: { ...passedCi, status: 'pending', passed: 4, pending: 3 } })),
  ).toMatchObject({ tone: 'run', label: 'CI 4/7' });
  expect(
    ciMarkOf(
      pullRow({
        number: 1,
        ci: {
          ...passedCi,
          status: 'fail',
          passed: 7,
          failed: 2,
          failedChecks: ['typecheck', 'e2e'],
        },
      }),
    ),
  ).toMatchObject({
    tone: 'fail',
    label: 'CI failed 2',
    title: 'CI failed, 2 checks: typecheck, e2e',
  });
  expect(ciMarkOf(pullRow({ number: 1, ci: { ...passedCi, headSha: 'b'.repeat(40) } })).tone).toBe(
    'run',
  );
  expect(
    ciMarkOf(pullRow({ number: 1, ci: { ...passedCi, status: 'none', passed: 0 } })).label,
  ).toBe('No CI');
  expect(proofMarkOf(pullRow({ number: 1 }))).toMatchObject({ tone: 'pass', label: 'Proof 2/2' });
  expect(proofMarkOf(pullRow({ number: 1, proof: { driven: 1, total: 3 } }))).toMatchObject({
    tone: 'miss',
    label: 'Proof 1/3',
  });
  expect(proofMarkOf(pullRow({ number: 1, proof: null })).label).toBe('Proof n/a');
});

test('High: a stale or failing sync shown as fresh, or a quiet repo shown as stale: the oldest good sync decides, 15 minutes is the line', () => {
  const now = new Date('2026-12-24T12:00:00.000Z');
  const minutesAgo = (minutes: number): string =>
    new Date(now.getTime() - minutes * 60_000).toISOString();
  expect(syncCueOf([{ syncedAt: minutesAgo(15), syncFailing: false }], now).kind).toBe('fresh');
  expect(syncCueOf([{ syncedAt: minutesAgo(16), syncFailing: false }], now)).toMatchObject({
    kind: 'stale',
    minutes: 16,
  });
  expect(
    syncCueOf(
      [
        { syncedAt: minutesAgo(1), syncFailing: false },
        { syncedAt: minutesAgo(40), syncFailing: false },
      ],
      now,
    ),
  ).toMatchObject({ kind: 'stale', minutes: 40 });
  expect(syncCueOf([{ syncedAt: minutesAgo(1), syncFailing: true }], now).kind).toBe('failing');
  expect(syncCueOf([{ syncedAt: null, syncFailing: false }], now).kind).toBe('none');
});

test('Medium: an open row that reads "yesterday 22:14" with no word for what happened', () => {
  const now = new Date(2026, 11, 24, 12, 0);
  const yesterday = new Date(2026, 11, 23, 22, 14).toISOString();
  expect(updatedTextOf(pullRow({ number: 1, updatedAt: yesterday }), now)).toBe(
    'updated yesterday 22:14',
  );
  expect(
    updatedTextOf(
      pullRow({ number: 1, updatedAt: new Date(2026, 11, 24, 9, 5).toISOString() }),
      now,
    ),
  ).toBe('updated 09:05');
});
