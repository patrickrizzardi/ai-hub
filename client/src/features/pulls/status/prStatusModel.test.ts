import { expect, test } from 'bun:test';

import type { MergeApproval } from '@shared/validation/Project';
import type { PullRow } from '@shared/validation/PullList';

import {
  ciMarkOf,
  filterCountsOf,
  hubChipOf,
  inFilter,
  proofMarkOf,
  syncCueOf,
  updatedTextOf,
} from './prStatusModel';
import type { HubChipKind } from './prStatusModel';
import { minutesAgo } from '@/test/kit';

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

test('Medium: the Open filter hiding a draft, a held or a running-CI pull request, or counting a merged one as open', () => {
  const pulls = [
    pullRow({ number: 1 }),
    pullRow({ number: 2, draft: true }),
    pullRow({ number: 3, ci: { ...passedCi, status: 'fail', failed: 1 } }),
    pullRow({ number: 4, ci: { ...passedCi, status: 'pending', pending: 2 } }),
    pullRow({ number: 5, state: 'merged' }),
    pullRow({ number: 6, state: 'closed' }),
  ];
  expect(inFilter(pulls, 'open').map((pull) => pull.number)).toEqual([1, 2, 3, 4]);
  expect(inFilter(pulls, 'merged').map((pull) => pull.number)).toEqual([5]);
  expect(filterCountsOf(pulls)).toEqual({ open: 4, merged: 1 });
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
  const verdictRead = { verdict: verdictOf('wouldAutoMerge') };
  expect(proofMarkOf(pullRow({ number: 1, proof: null, ...verdictRead }))).toMatchObject({
    tone: 'na',
    label: 'Proof n/a',
  });
});

test('Medium: a pull request that touches screens reading Proof n/a before its verdict is read, or a rule sync reading pending forever', () => {
  const noProofYet = { proof: null };
  expect(proofMarkOf(pullRow({ number: 1, ...noProofYet, verdict: null }))).toMatchObject({
    tone: 'pending',
    label: 'Proof pending',
  });
  expect(
    proofMarkOf(
      pullRow({
        number: 1,
        ...noProofYet,
        verdict: { ...verdictOf('wouldAutoMerge')!, onOlderHead: true },
      }),
    ).tone,
  ).toBe('pending');
  expect(
    proofMarkOf(
      pullRow({
        number: 1,
        ...noProofYet,
        verdict: null,
        ruleSync: { rules: null, filesUrl: 'https://github.com/chief/shop/pull/1/files' },
      }),
    ).tone,
  ).toBe('na');
});

test('High: a stale or failing sync shown as fresh, or a quiet repo shown as stale: the oldest good sync decides, 15 minutes is the line', () => {
  const now = new Date('2026-12-24T12:00:00.000Z');
  expect(
    syncCueOf([{ syncedAt: minutesAgo(15, now.getTime()), syncFailing: false }], now).kind,
  ).toBe('fresh');
  expect(
    syncCueOf([{ syncedAt: minutesAgo(16, now.getTime()), syncFailing: false }], now),
  ).toMatchObject({
    kind: 'stale',
    minutes: 16,
  });
  expect(
    syncCueOf(
      [
        { syncedAt: minutesAgo(1, now.getTime()), syncFailing: false },
        { syncedAt: minutesAgo(40, now.getTime()), syncFailing: false },
      ],
      now,
    ),
  ).toMatchObject({ kind: 'stale', minutes: 40 });
  expect(syncCueOf([{ syncedAt: minutesAgo(1, now.getTime()), syncFailing: true }], now).kind).toBe(
    'failing',
  );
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
