import { describe, expect, test } from 'bun:test';

import { checklistItem } from './fixtures';
import { orderChecklist } from './order';

const idsOf = (items: ReadonlyArray<{ readonly id: number }>): Array<number> =>
  items.map((item) => item.id);

describe('orderChecklist', () => {
  test('High: a card never comes before a card it waits on, and free cards go by status then id', () => {
    const ordered = orderChecklist([
      checklistItem(1, { status: 'queued', dependsOn: [3] }),
      checklistItem(2, { status: 'backlog' }),
      checklistItem(3, { status: 'inProgress' }),
      checklistItem(4, { status: 'done' }),
      checklistItem(5, { status: 'cancelled' }),
      checklistItem(6, { status: 'done', dependsOn: [1] }),
    ]);
    expect(idsOf(ordered)).toEqual([4, 3, 1, 6, 2, 5]);
  });

  test('High: a dependency cycle and a dependency outside the list still list every card once', () => {
    const ordered = orderChecklist([
      checklistItem(1, { dependsOn: [2] }),
      checklistItem(2, { dependsOn: [1] }),
      checklistItem(3, { dependsOn: [99, 3] }),
    ]);
    expect([...idsOf(ordered)].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect(ordered).toHaveLength(3);
  });
});
