import { expect, test } from 'bun:test';

import type { AutoMergeReadiness, KindReadiness } from '@shared/validation/AutoMergeReadiness';

import { missingItemsOf } from './readinessModel';

const kind = (id: string, state: KindReadiness['state']): KindReadiness => {
  const shared = { id, group: 'core' as const, catches: 'something' };
  if (state === 'covered') return { ...shared, state, check: 'validate', defines: ['a.json'] };
  if (state === 'na' || state === 'waived') return { ...shared, state, reason: 'none here' };
  return { ...shared, state, problem: 'not in verification.json' };
};

const readiness = (overrides: Partial<AutoMergeReadiness>): AutoMergeReadiness => ({
  projectId: 1,
  state: 'notReady',
  problems: [],
  baseRef: 'main',
  baseSha: 'a'.repeat(40),
  readAt: '2026-12-11T14:52:00.000Z',
  manifest: { state: 'found', problem: null, namedKinds: 3 },
  featureMap: { needed: false, state: 'ok' },
  missing: [],
  kinds: [],
  ...overrides,
});

// Medium: a Git tab line that names kinds one by one, hides a missing feature map, or lists every
// kind of a project with no manifest instead of saying the manifest is missing.
test('the missing items name the kinds together, the feature map when needed, and one line for a missing manifest', () => {
  expect(
    missingItemsOf(
      readiness({
        kinds: [
          kind('format', 'covered'),
          kind('property-tests', 'missing'),
          kind('ui-proof', 'missing'),
        ],
        featureMap: { needed: true, state: 'missing' },
      }),
    ),
  ).toEqual([
    { lead: 'kinds', codes: ['property-tests', 'ui-proof'] },
    { lead: 'feature map', codes: [] },
  ]);
  expect(
    missingItemsOf(
      readiness({
        manifest: { state: 'missing', problem: null, namedKinds: 0 },
        kinds: [kind('format', 'missing'), kind('lint', 'missing')],
      }),
    ),
  ).toEqual([{ lead: 'no verification.json', codes: [] }]);
  expect(missingItemsOf(readiness({ kinds: [kind('format', 'na')] }))).toEqual([]);
});
