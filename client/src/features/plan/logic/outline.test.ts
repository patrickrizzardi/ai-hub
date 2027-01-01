import { describe, expect, test } from 'bun:test';

import { makePlan } from '../../board/fixtures';
import { firstSelection, numbersOf, outlineOf } from './outline';
import { buildTree, planKey } from './tree';

const tree = buildTree({
  plans: [
    makePlan(1, { level: 'strategic' }),
    makePlan(2, { level: 'operational', parentPlanId: 1, lineKey: 'L0' }),
    makePlan(3, { level: 'operational', parentPlanId: 1, lineKey: 'L1' }),
    makePlan(4, { level: 'tactical', parentPlanId: 3 }),
    makePlan(5, { level: 'strategic' }),
    makePlan(6, { level: 'operational' }),
    makePlan(7, { level: 'tactical', parentPlanId: 6 }),
  ],
  tasks: [],
  todos: [],
});

describe('outline', () => {
  test('Medium: strategic plans are the chapters and every other plan without a parent is unlinked (bug: a plan with no strategic parent numbered as a chapter, or a strategic plan dropped into the unlinked group)', () => {
    expect(outlineOf(tree)).toEqual({
      chapters: [planKey(1), planKey(5)],
      unlinked: [planKey(6)],
    });
  });

  test("Medium: plans are numbered like a book's contents and the unlinked group has no numbers (bug: a child numbered from the whole list instead of its place under its parent)", () => {
    expect([...numbersOf(tree)]).toEqual([
      [planKey(1), '1'],
      [planKey(2), '1.1'],
      [planKey(3), '1.2'],
      [planKey(4), '1.2.1'],
      [planKey(5), '2'],
    ]);
  });

  test('Medium: the tab opens on the first chapter, else the first unlinked plan (bug: the tab opening on a card or a hidden row)', () => {
    expect(firstSelection(tree)).toBe(planKey(1));
    expect(
      firstSelection(
        buildTree({ plans: [makePlan(6, { level: 'operational' })], tasks: [], todos: [] }),
      ),
    ).toBe(planKey(6));
  });
});
