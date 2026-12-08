import { expect, test } from 'bun:test';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { assignLanes, LANE_COLOURS, monogramCandidates } from './lanes';
import type { LaneSubject } from './lanes';

const row = (id: number, who: string | null, mine = false): LaneSubject => ({ id, who, mine });

// High tier (a formatter). Catches: two worktrees showing the same monogram, which is how the owner
// tells which worktree a save lands in, and a name that yields no letters crashing the strip.
test.each([
  ['Test Fixer', 'TF'],
  ['Frontend Engineer', 'FE'],
  ['Contract Test Engineer', 'CT'],
  ['Director of Engineering', 'DO'],
  ['planner', 'PL'],
  ['', 'AG'],
])('monogram of %p starts with %p', (name, expected) => {
  const [first] = monogramCandidates(name);
  expect(first).toBe(expected);
  expect(monogramCandidates(name).every((candidate) => candidate.length === 2)).toBe(true);
});

test('a second agent with the same initials takes another monogram, and each lane gets its own colour', () => {
  const lanes = assignLanes([
    row(9, 'Frontend Engineer'),
    row(3, 'Front End Fixer'),
    row(1, null, true),
    row(5, 'Backend Engineer'),
  ]);
  expect(lanes.get(1)).toEqual({ monogram: 'YOU', tone: 'you' });
  // lower worktree id first: Front End Fixer (3) is handed FE, so Frontend Engineer (9) moves on
  expect(lanes.get(3)?.monogram).toBe('FE');
  expect(lanes.get(9)?.monogram).toBe('FR');
  expect(lanes.get(5)?.monogram).toBe('BE');
  expect(new Set([3, 5, 9].map((id) => lanes.get(id)?.tone)).size).toBe(3);
});

test('more agents than the six colours wrap around, and a repeated monogram falls back to the first candidate', () => {
  const rows = Array.from({ length: 7 }, (_, index) => row(index + 1, 'Test Fixer'));
  const lanes = assignLanes(rows);
  expect(lanes.get(1)?.tone).toBe(lanes.get(7)?.tone);
  expect(new Set([1, 2, 3, 4, 5, 6].map((id) => lanes.get(id)?.tone)).size).toBe(6);
  expect(lanes.get(7)?.monogram).toBe('TF');
});

// Medium tier. Catches: VS Code's badges (which take LANE_COLOURS) showing a different colour from
// the client's strip for the same lane, since the stylesheet cannot import the constants.
test("LANE_COLOURS equal the client stylesheet's lane colours", () => {
  const css = readFileSync(join(import.meta.dir, '../../client/src/styles/index.css'), 'utf8');
  for (const [tone, colour] of Object.entries(LANE_COLOURS)) {
    expect(css).toContain(`--color-lane-${tone}: ${colour};`);
  }
});
