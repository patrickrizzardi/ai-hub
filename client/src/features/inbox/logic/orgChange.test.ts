import { expect, test } from 'bun:test';

import type { OrgShape } from '@shared/validation/Org';

import { chartRows } from './orgChange';

const names: Record<number, string> = { 1: 'planner', 2: 'reviewer', 3: 'recon' };
const nameOf = (id: number): string => names[id] ?? `#${id}`;

const shapeWith = (lines: OrgShape['lines']): OrgShape => ({
  seats: [1, 2, 3],
  lines,
  ownerLines: [1],
  groups: [],
});

// Bug: an org change that adds or removes an observe line showed no chart row, so the owner
// approved it without seeing the line. Tier: Medium (what the owner sees before approving).
test('an added or removed observe line gets its own chart row, marked and in the observer-to-watched order', () => {
  const [added] = chartRows(
    shapeWith([{ from: 2, to: 1, kind: 'observe' }]),
    shapeWith([
      { from: 2, to: 1, kind: 'observe' },
      { from: 2, to: 3, kind: 'observe' },
    ]),
    nameOf,
  );
  expect(added).toEqual({
    key: 'observe',
    label: 'Observe lines',
    before: [{ label: 'reviewer → planner', mark: null }],
    after: [
      { label: 'reviewer → planner', mark: null },
      { label: 'reviewer → recon', mark: 'add' },
    ],
  });

  const [removed] = chartRows(
    shapeWith([{ from: 2, to: 1, kind: 'observe' }]),
    shapeWith([]),
    nameOf,
  );
  expect(removed?.key).toBe('observe');
  expect(removed?.before).toEqual([{ label: 'reviewer → planner', mark: 'del' }]);
  expect(removed?.after).toEqual([]);
});
