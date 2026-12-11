import { expect, test } from 'bun:test';

import type { OrgShape } from '@shared/validation/Org';

import { orgEffectOf } from '@shared/utils/orgEdits';

import { chartRows, effectLines, widenedText } from './orgChange';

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

// Bug: an observe-only change got no "What it does" sentence (orgEffectOf read delegate and consult
// pairs alone), so the owner approved a seat reading other agents' sessions without being told.
// It widens no dispatch or consult, so the amber box stays away. Tier: Medium.
test('an observe line gets an effect sentence saying read and suggest only, and no widened box', () => {
  const without = shapeWith([]);
  const withLine = shapeWith([{ from: 2, to: 1, kind: 'observe' }]);

  const gained = orgEffectOf(without, withLine);
  expect(effectLines(gained, nameOf)).toEqual([
    "reviewer can now observe planner: it reads what is said in planner's sessions and can send suggestions into them. It cannot stop, change or dispatch anything.",
    'Hub tools: reviewer gains suggest.',
    'Running sessions lose reach at once; new tools reach a session when it next starts.',
  ]);
  expect(widenedText(gained, nameOf)).toBeNull();

  const lost = orgEffectOf(withLine, without);
  expect(effectLines(lost, nameOf)).toContain(
    "reviewer can no longer observe planner: it no longer sees planner's sessions or sends suggestions into them.",
  );
  expect(effectLines(lost, nameOf)).toContain(
    'Running sessions lose reach at once; new tools reach a session when it next starts.',
  );
});
