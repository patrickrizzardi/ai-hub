import type { RuleConflictView } from '@shared/validation/RuleSync';
import { expect, test } from 'bun:test';

import { conflictDiffInput, conflictOfCard, isConflictTitled } from './ruleConflict';

const conflict = (over: Partial<RuleConflictView> = {}): RuleConflictView => ({
  taskId: 901,
  projectId: 3,
  path: '.claude/rules/branching.md',
  hubText: 'hub\n',
  fileText: 'repo\n',
  ...over,
});

// Bug: a conflict's diff reads hub to repository, so Approve (which writes the hub's text to the
// repository) shows the opposite of what it does; or a deleted side is diffed as the string "null",
// or goes unsaid. Tier: Low-presentation logic, kept because the direction and the null side are the
// whole of what the owner judges Approve by.
test('the diff runs from the repository version to the hub version, a deleted side as empty text', () => {
  expect(conflictDiffInput(conflict())).toEqual({
    label: '.claude/rules/branching.md: repository version → hub version',
    before: 'repo\n',
    after: 'hub\n',
  });
  expect(conflictDiffInput(conflict({ fileText: null }))).toEqual({
    label: '.claude/rules/branching.md: deleted in the repository → hub version',
    before: '',
    after: 'hub\n',
  });
  expect(conflictDiffInput(conflict({ hubText: null }))).toEqual({
    label: '.claude/rules/branching.md: repository version → deleted in the hub',
    before: 'repo\n',
    after: '',
  });
});

// Bug: an ordinary approval card gets a diff (or a conflict's diff goes onto the wrong card)
// because cards are matched by something other than the conflict's own task id.
test('a card is a conflict only when the hub lists one for its id', () => {
  const listed = [conflict({ taskId: 901 }), conflict({ taskId: 902 })];
  expect(conflictOfCard(listed, 902)?.taskId).toBe(902);
  expect(conflictOfCard(listed, 903)).toBeUndefined();
  expect(isConflictTitled({ title: 'Rule sync conflict: branching' })).toBe(true);
  expect(isConflictTitled({ title: 'Order the quiet case fan' })).toBe(false);
});
