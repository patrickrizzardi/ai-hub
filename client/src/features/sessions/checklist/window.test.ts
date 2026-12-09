import { describe, expect, test } from 'bun:test';

import type { TaskStatus } from '@shared/validation/Board';

import { checklistItem } from './fixtures';
import { windowOf } from './window';

const listOf = (statuses: ReadonlyArray<TaskStatus>) =>
  statuses.map((status, index) => checklistItem(index + 1, { status }));

const idsOf = (rows: ReadonlyArray<{ readonly id: number }>): Array<number> =>
  rows.map((row) => row.id);

describe('windowOf', () => {
  const twelve = listOf([
    'done',
    'done',
    'done',
    'done',
    'done',
    'inProgress',
    'inProgress',
    'queued',
    'queued',
    'backlog',
    'backlog',
    'cancelled',
  ]);

  test('Medium: five rows from the last finished card, never past the end', () => {
    expect(idsOf(windowOf(twelve, { hideDone: false, expanded: false }).rows)).toEqual([
      5, 6, 7, 8, 9,
    ]);
    const nearEnd = listOf(['done', 'done', 'done', 'done', 'done', 'done', 'queued', 'queued']);
    expect(idsOf(windowOf(nearEnd, { hideDone: false, expanded: false }).rows)).toEqual([
      4, 5, 6, 7, 8,
    ]);
  });

  test('Medium: hide done starts at the next open card, and the count keeps the done and leaves out the cancelled', () => {
    const hidden = windowOf(twelve, { hideDone: true, expanded: false });
    expect(idsOf(hidden.rows)).toEqual([6, 7, 8, 9, 10]);
    expect(hidden).toMatchObject({ done: 5, counted: 11, listed: 7 });
    expect(idsOf(windowOf(twelve, { hideDone: false, expanded: true }).rows)).toHaveLength(12);
  });
});
