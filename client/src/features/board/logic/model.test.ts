import type { DependencyGate, TaskStatus } from '@shared/validation/Board';
import { expect, test } from 'bun:test';

import { makeTask } from '../fixtures';
import {
  chainOf,
  closedNewestFirst,
  columnsOf,
  indexOf,
  isReady,
  lanesOf,
  loopPath,
  openDependencies,
  runsInParallel,
  triggerEditable,
  triggerKindWord,
  triggerText,
  unlockCount,
} from './model';

// Bug: a status lands in the wrong column, or a card waiting on Patrick sinks below the rest of
// its status where he would miss it. Tier: High (the grouping every column renders from).
test('the nine statuses fold into six columns, with the cards waiting on Patrick first', () => {
  const statuses: Array<TaskStatus> = [
    'backlog',
    'queued',
    'inProgress',
    'needsReview',
    'inReview',
    'blocked',
    'parked',
    'done',
    'cancelled',
  ];
  const tasks = [
    ...statuses.map((status, index) => makeTask(index + 1, { status })),
    makeTask(20, { status: 'blocked', blockedBy: 'lead', blockedReason: 'a lead unblocks' }),
    makeTask(21, { status: 'blocked', blockedBy: 'patrick', blockedReason: 'order the fan' }),
  ];
  const columns = columnsOf(tasks);
  expect(columns.map((column) => [column.group.key, column.count])).toEqual([
    ['backlog', 1],
    ['queued', 1],
    ['doing', 1],
    ['review', 2],
    ['held', 4],
    ['closed', 2],
  ]);
  const blocked = columns.find((column) => column.group.key === 'held')?.byStatus[0];
  expect(blocked?.cards.map((card) => card.id)).toEqual([21, 6, 20]);
});

// Bug: Ready shows on a card that cannot start, or a card is blocked by something that already
// satisfies the gate; the gate setting moves what counts as done enough. Tier: High (Ready and
// "Blocked by" decide which card the user starts).
test.each<[DependencyGate, TaskStatus, boolean]>([
  ['done', 'done', true],
  ['done', 'inReview', false],
  ['inReview', 'inReview', true],
  ['inReview', 'needsReview', false],
  ['needsReview', 'needsReview', true],
  ['done', 'blocked', false],
  ['needsReview', 'parked', false],
  ['done', 'cancelled', false],
])('under the %s gate a dependency at %s satisfies it: %p', (gate, status, satisfied) => {
  const tasks = [makeTask(1, { status }), makeTask(2, { status: 'queued', dependsOn: [1] })];
  const cards = indexOf(tasks);
  const second = tasks[1]!;
  expect(openDependencies(second, cards, gate)).toHaveLength(satisfied ? 0 : 1);
  expect(isReady(second, cards, gate)).toBe(satisfied);
});

// Bug: a card waiting on a card another project's board does not hold is shown as blocked by
// something that is not there, or as Ready when the hub would refuse it. Tier: High (Ready and
// "Blocked by" decide which card the user starts).
test('a dependency this board does not hold is left to the hub, and only queued cards are Ready', () => {
  const tasks = [
    makeTask(2, { status: 'queued', dependsOn: [99] }),
    makeTask(3, { status: 'backlog' }),
  ];
  const cards = indexOf(tasks);
  expect(isReady(tasks[0]!, cards, 'done')).toBe(true);
  expect(isReady(tasks[1]!, cards, 'done')).toBe(false);
});

// Bug: "unlocks N" counts cards that are already finished, so the number never reaches zero.
// Tier: High (the count on every card).
test('unlocks counts the dependents still open', () => {
  const tasks = [
    makeTask(1, { status: 'inProgress' }),
    makeTask(2, { dependsOn: [1] }),
    makeTask(3, { status: 'done', dependsOn: [1] }),
    makeTask(4, { status: 'cancelled', dependsOn: [1] }),
  ];
  expect(unlockCount(tasks[0]!, tasks)).toBe(1);
});

// Bug: the chain highlight stops at the first link, misses a branch, or never ends on bad data.
// Tier: High (the highlight and the panel's Sequence read it).
test('the chain walks every card upstream and downstream, and ends on a loop', () => {
  const tasks = [
    makeTask(1),
    makeTask(2, { dependsOn: [1] }),
    makeTask(3, { dependsOn: [2] }),
    makeTask(4, { dependsOn: [2] }),
    makeTask(5, { dependsOn: [1] }),
    makeTask(6),
  ];
  const chain = chainOf(2, tasks);
  expect([...chain.up]).toEqual([1]);
  expect([...chain.down].sort()).toEqual([3, 4]);
  expect(runsInParallel(2, tasks).map((card) => card.id)).toEqual([5]);

  const looped = [makeTask(1, { dependsOn: [2] }), makeTask(2, { dependsOn: [1] })];
  const around = chainOf(1, looped);
  expect([...around.up]).toEqual([2]);
  expect([...around.down]).toEqual([2]);
});

// Bug: a dependency that closes a loop is sent to the hub as if it were fine, or the loop is named
// wrongly. Tier: High (the check behind the refusal's wording).
test('a dependency that would close a loop names the way round', () => {
  const tasks = [makeTask(1), makeTask(2, { dependsOn: [1] }), makeTask(3, { dependsOn: [2] })];
  // making 1 wait on 3 closes 1 <- 2 <- 3 into a loop
  expect(loopPath(3, 1, tasks)).toEqual([3, 2, 1]);
  expect(loopPath(2, 3, tasks)).toBeNull();
});

// Bug: the closed list is not newest first, or the global board loses its No project lane.
// Tier: High (ordering and lanes the user reads the board by).
test('closed cards list newest first, and lanes end with the cards that have no project', () => {
  const closed = [
    makeTask(1, { status: 'done', statusChangedAt: '2026-10-30T10:00:00.000Z' }),
    makeTask(2, { status: 'cancelled', statusChangedAt: '2026-11-01T10:00:00.000Z' }),
    makeTask(3, { status: 'done', statusChangedAt: '2026-10-31T10:00:00.000Z' }),
    makeTask(4, { status: 'backlog' }),
  ];
  expect(closedNewestFirst(closed).map((card) => card.id)).toEqual([2, 3, 1]);

  const lanes = lanesOf(
    [
      makeTask(1, { projectId: 2 }),
      makeTask(2, { projectId: null }),
      makeTask(3, { projectId: 1 }),
    ],
    [1, 2],
  );
  expect(lanes.map((lane) => [lane.projectId, lane.cards.length])).toEqual([
    [1, 1],
    [2, 1],
    [null, 1],
  ]);
});

// Bug: a parked card whose trigger is a date or a file change shows an empty trigger box (the board
// only knew a sentence and a card), and offers an editor that cannot edit it. Tier: Medium (what a
// parked card says brings it back).
test('a date and a file-change trigger read as sentences, and only a sentence or a card is editable', () => {
  const date = makeTask(1, {
    status: 'parked',
    triggerKind: 'date',
    triggerAt: '2026-12-01T09:00:00.000Z',
  });
  const file = makeTask(2, {
    status: 'parked',
    triggerKind: 'fileChange',
    triggerPath: 'docs/contracts/*.md',
  });
  expect(triggerText(date)).toMatch(/^On .*2026|^On .*Dec/);
  expect(triggerText(file)).toBe('When docs/contracts/*.md changes');
  expect(triggerKindWord('date')).toBe('a date');
  expect(
    ['text', 'cardDone', 'date', 'fileChange'].map((kind) => triggerEditable(kind as never)),
  ).toEqual([true, true, false, false]);
});
