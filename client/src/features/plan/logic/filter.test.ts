import { describe, expect, test } from 'bun:test';

import { makePlan, makeTask } from '../../board/fixtures';
import { cardState, filterCounts, viewOf } from './filter';
import { buildTree, planKey } from './tree';

const rollup = (state: 'notStarted' | 'doing' | 'done') => ({ state, cards: 1, cardsDone: 0 });

const tree = buildTree({
  plans: [
    makePlan(1, { level: 'strategic', status: 'backlog', rollup: rollup('doing') }),
    makePlan(2, {
      level: 'operational',
      parentPlanId: 1,
      status: 'backlog',
      rollup: rollup('doing'),
    }),
    makePlan(3, {
      level: 'tactical',
      parentPlanId: 2,
      status: 'inProgress',
      rollup: rollup('done'),
    }),
    makePlan(4, { level: 'operational', status: 'inProgress', rollup: rollup('notStarted') }),
  ],
  tasks: [],
  todos: [],
});

describe('filter', () => {
  test("Medium: the counts and the filter read each plan's rolled-up state, not its own status (bug: a strategic plan whose child plans are being worked counted as not started)", () => {
    expect(filterCounts(tree)).toEqual({ all: 4, doing: 2, notStarted: 1, done: 1 });
    expect([...(viewOf(tree, 'doing')?.matches ?? [])]).toEqual([planKey(1), planKey(2)]);
  });

  test('Medium: plans above a match stay as context and the rest are left out (bug: a match shown without the plans it belongs to, or with unrelated plans)', () => {
    const view = viewOf(tree, 'done');
    expect([...(view?.matches ?? [])]).toEqual([planKey(3)]);
    expect([...(view?.context ?? [])]).toEqual([planKey(2), planKey(1)]);
    expect(viewOf(tree, 'all')).toBeNull();
  });

  test.each([
    ['done', 'done'],
    ['inProgress', 'doing'],
    ['needsReview', 'doing'],
    ['inReview', 'doing'],
    ['queued', 'notStarted'],
    ['blocked', 'notStarted'],
  ] as const)(
    "Medium: a %s card reads as %s, the hub's own rule (bug: a card row disagreeing with the plan rollup the hub counted)",
    (status, expected) => {
      expect(cardState(makeTask(1, { status }))).toBe(expected);
    },
  );
});
