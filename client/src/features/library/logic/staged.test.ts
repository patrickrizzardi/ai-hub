import { describe, expect, test } from 'bun:test';

import type { ItemChange, StagedAction } from './staged';
import {
  emptyStaged,
  nextItemChange,
  pruneDeleted,
  shownCheck,
  stagedCounts,
  stagedReducer,
  toChanges,
} from './staged';

describe('High: a click on a bulk box (bug: a click on a bulk box stages the wrong change, or a third click never returns an item to "keep as it is")', () => {
  test.each<[string, ItemChange, number, ItemChange]>([
    ['some have it: keep goes to add', 'keep', 2, 'add'],
    ['some have it: add goes to remove', 'add', 2, 'remove'],
    ['some have it: remove goes back to keep', 'remove', 2, 'keep'],
    ['all have it: keep goes to remove', 'keep', 3, 'remove'],
    ['all have it: remove goes back to keep', 'remove', 3, 'keep'],
    ['none have it: keep goes to add', 'keep', 0, 'add'],
    ['none have it: add goes back to keep', 'add', 0, 'keep'],
  ])('%s', (_case, current, have, next) => {
    expect(nextItemChange(current, have, 3)).toBe(next);
  });
});

test.each<[ItemChange, number, boolean | 'indeterminate']>([
  ['keep', 3, true],
  ['keep', 1, 'indeterminate'],
  ['keep', 0, false],
  ['add', 1, true],
  ['remove', 3, false],
])(
  "High: a box with %s staged on %i of 3 shows %p (bug: the box shows today's state instead of what the save will leave, so a staged change looks like no change)",
  (change, have, shown) => {
    expect(shownCheck(change, have, 3)).toBe(shown);
  },
);

test('High: only touched fields reach the request, in canonical order, and each tab counts its own (bug: a field nobody touched goes into the bulk body and overwrites every agent, or nothing staged still posts a request)', () => {
  expect(toChanges(emptyStaged)).toBeNull();
  const staged = (
    [
      { type: 'setModel', value: 'sonnet' },
      { type: 'setItem', field: 'tools', id: 'WebFetch', change: 'add' },
      { type: 'setItem', field: 'tools', id: 'Bash', change: 'add' },
      { type: 'setItem', field: 'rules', id: 7, change: 'remove' },
      { type: 'setItem', field: 'roles', id: 4, change: 'add' },
      { type: 'setItem', field: 'roles', id: 4, change: 'keep' },
    ] satisfies Array<StagedAction>
  ).reduce(stagedReducer, emptyStaged);

  expect(toChanges(staged)).toEqual({
    defaultModel: 'sonnet',
    rules: { add: [], remove: [7] },
    tools: { add: ['Bash', 'WebFetch'], remove: [] },
  });
  expect(stagedCounts(staged)).toEqual({
    identity: 1,
    tools: 2,
    rules: 1,
    runbooks: 0,
    projects: 0,
    total: 4,
  });
  expect(toChanges(stagedReducer(staged, { type: 'reset' }))).toBeNull();
});

test('High: a deleted item leaves the staging, and a list not loaded yet drops nothing (bug: a role, rule, runbook or project deleted while bulk edit has it staged stays in the request, so the preview 404s and only Discard recovers)', () => {
  const staged = (
    [
      { type: 'setItem', field: 'roles', id: 4, change: 'add' },
      { type: 'setItem', field: 'roles', id: 5, change: 'remove' },
      { type: 'setItem', field: 'rules', id: 4, change: 'add' },
      { type: 'setItem', field: 'runbooks', id: 7, change: 'add' },
    ] satisfies Array<StagedAction>
  ).reduce(stagedReducer, emptyStaged);

  expect(pruneDeleted(staged, {})).toBe(staged);
  expect(pruneDeleted(staged, { roles: new Set([4, 5]), rules: new Set([4]) })).toBe(staged);
  const pruned = pruneDeleted(staged, {
    roles: new Set([5]),
    rules: new Set([4]),
    runbooks: new Set(),
  });
  expect(pruned.roles).toEqual({ add: [], remove: [5] });
  expect(pruned.rules).toEqual({ add: [4], remove: [] });
  expect(pruned.runbooks).toEqual({ add: [], remove: [] });
});
