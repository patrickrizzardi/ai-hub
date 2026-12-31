import { describe, expect, test } from 'bun:test';

import type { TaskView } from '@shared/validation/Board';

import { makePlan, makeTask, makeTodo } from '../../board/fixtures';
import { buildTree, cardKey, crumbsOf, dependencyOrder, liveKeys, planKey, stepKey } from './tree';

/*
 * The Plan tab's tree logic as pure functions (Medium tier: what the tree and the trail show is
 * derived here, and a wrong derivation reads as a wrong plan). One table per contract.
 */

// a strategic plan 1, its child plan 2 (rapid), plan 2's cards 10 (done) and 11 (in progress,
// after 10) with steps, and a done card 12 directly under plan 1
const board = {
  plans: [
    makePlan(1, { title: 'Big', level: 'strategic' }),
    makePlan(2, { title: 'Small', parentPlanId: 1, level: 'operational' }),
  ],
  tasks: [
    makeTask(11, { planId: 2, status: 'inProgress', dependsOn: [10] }),
    makeTask(10, { planId: 2, status: 'done' }),
    makeTask(12, { planId: 1, status: 'done' }),
  ],
  todos: [makeTodo(100, 11, { done: true, text: 'one' }), makeTodo(101, 11, { text: 'two' })],
};
const tree = buildTree(board);

describe('dependencyOrder', () => {
  const ids = (cards: Array<TaskView>): Array<number> => cards.map((card) => card.id);
  test.each([
    ['a dependency comes first', [makeTask(1, { dependsOn: [2] }), makeTask(2)], [2, 1]],
    ['id order when nothing depends', [makeTask(3), makeTask(1)], [1, 3]],
    [
      'a dependency outside the list is ignored',
      [makeTask(2, { dependsOn: [99] }), makeTask(1)],
      [1, 2],
    ],
    [
      'a loop falls back to id order without hanging',
      [makeTask(1, { dependsOn: [2] }), makeTask(2, { dependsOn: [1] })],
      [1, 2],
    ],
  ])(
    "Medium: %s (bug: a rapid plan's phases listed in id order, so a card shows before the card it waits on)",
    (_name, cards, expected) => {
      expect(ids(dependencyOrder(cards))).toEqual(expected);
    },
  );
});

describe('crumbsOf', () => {
  test.each([
    [
      'a step names its card, the card its plan, the child plan its parent',
      stepKey(101),
      ['Step 2 of 2: two', 'Card #11, 2nd of 2 in Small', 'plan #2, 1st of 2 in Big'],
    ],
    ['a card directly under the top plan', cardKey(12), ['Card #12, 1st of 1 in Big']],
    ['the top plan picked has its own crumb', planKey(1), ['plan #1 Big']],
    [
      'a child plan picked reads by its title, then its place in its parent',
      planKey(2),
      ['plan #2 Small', 'plan #2, 1st of 2 in Big'],
    ],
    ['nothing picked writes no trail', null, []],
  ])(
    'Medium: %s (bug: the trail dropping a link of the chain, naming a plan twice, or listing the top plan when the card and child plan crumbs already name it)',
    (_name, key, expected) => {
      expect(crumbsOf(tree, key).map((crumb) => crumb.text)).toEqual(expected);
    },
  );
});

describe('liveKeys', () => {
  test("Medium: keeps a live card, every step of it and each plan above it, and nothing done (bug: Live now hiding a live card's steps or the plans above it, or keeping a done card)", () => {
    expect([...liveKeys(tree)].sort()).toEqual(
      [planKey(1), planKey(2), cardKey(11), stepKey(100), stepKey(101)].sort(),
    );
  });
});
