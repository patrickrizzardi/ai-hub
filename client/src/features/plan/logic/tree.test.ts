import { describe, expect, test } from 'bun:test';

import type { TaskView } from '@shared/validation/Board';

import { makeTask } from '../../board/fixtures';
import { dependencyOrder } from './tree';

/*
 * The Plan tab's tree logic as pure functions (Medium tier: what the tree shows is derived here, and
 * a wrong derivation reads as a wrong plan). One table per contract.
 */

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
