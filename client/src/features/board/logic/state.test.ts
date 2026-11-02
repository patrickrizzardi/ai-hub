import { expect, test } from 'bun:test';

import { makePlan, makeTask, makeTodo } from '../fixtures';
import type { BoardPush, BoardScope, BoardState } from './state';
import { applyPush, scopeFromId, scopeHolds, scopeId, settleLoad } from './state';

const all: BoardScope = { kind: 'all' };
const project1: BoardScope = { kind: 'project', projectId: 1 };

const board = (over: Partial<BoardState> = {}): BoardState => ({
  plans: [],
  tasks: [],
  todos: [],
  ...over,
});

// Bug: a pushed row that lost a race with a newer answer puts the card back to an older status
// (the card jumps back after a drag), or a newer push is ignored. Tier: High (the board cache's
// reducer; every row the board shows passes through it).
test('a row replaces the held card when it is as new or newer, and is dropped when older', () => {
  const held = board({ tasks: [makeTask(1, { status: 'queued', version: 3 })] });
  const newer = applyPush(held, all, {
    kind: 'task',
    row: makeTask(1, { status: 'inProgress', version: 4 }),
  });
  expect(newer.tasks[0]?.status).toBe('inProgress');

  const older = applyPush(newer, all, {
    kind: 'task',
    row: makeTask(1, { status: 'queued', version: 3 }),
  });
  expect(older).toBe(newer);

  const same = applyPush(newer, all, {
    kind: 'task',
    row: makeTask(1, { status: 'inProgress', version: 4, title: 'Renamed' }),
  });
  expect(same.tasks[0]?.title).toBe('Renamed');
});

// Bug: a card moved to another project stays on the old project's board (with its steps), or a
// card of another project appears on a project board. Tier: High (what a board holds).
test('a project board holds its project only: a card moved out leaves with its steps, a foreign card stays out', () => {
  const held = board({
    tasks: [makeTask(1, { projectId: 1 }), makeTask(2, { projectId: 1 })],
    todos: [makeTodo(10, 1), makeTodo(11, 2)],
  });
  const moved = applyPush(held, project1, {
    kind: 'task',
    row: makeTask(1, { projectId: 2, version: 2 }),
  });
  expect(moved.tasks.map((task) => task.id)).toEqual([2]);
  expect(moved.todos.map((todo) => todo.id)).toEqual([11]);

  const foreign = applyPush(moved, project1, {
    kind: 'task',
    row: makeTask(7, { projectId: 2 }),
  });
  expect(foreign).toBe(moved);

  const arrived = applyPush(moved, project1, { kind: 'task', row: makeTask(8, { projectId: 1 }) });
  expect(arrived.tasks.map((task) => task.id)).toEqual([2, 8]);
});

test('the global board takes a card from any project and the none board only those with no project', () => {
  expect(scopeHolds(all, 5)).toBe(true);
  expect(scopeHolds({ kind: 'none' }, null)).toBe(true);
  expect(scopeHolds({ kind: 'none' }, 1)).toBe(false);
  expect(scopeFromId(scopeId(project1))).toEqual(project1);
  expect(scopeFromId('nonsense')).toBeNull();
});

// Bug: a worker's step ticks on the wrong card, a removed step comes back, or an old copy of a
// step undoes a newer tick. Tier: High (the live checklist reads these rows).
test('steps follow their card, drop an older copy, and go when removed', () => {
  const held = board({
    tasks: [makeTask(1)],
    todos: [makeTodo(10, 1, { done: true, updatedAt: '2026-11-01T21:00:00.000Z' })],
  });
  const stale = applyPush(held, all, {
    kind: 'taskTodo',
    row: makeTodo(10, 1, { done: false, updatedAt: '2026-11-01T20:00:00.000Z' }),
  });
  expect(stale).toBe(held);

  const orphan = applyPush(held, all, { kind: 'taskTodo', row: makeTodo(30, 99) });
  expect(orphan).toBe(held);

  const added = applyPush(held, all, { kind: 'taskTodo', row: makeTodo(11, 1) });
  expect(added.todos.map((todo) => todo.id)).toEqual([10, 11]);

  const removed = applyPush(added, all, { kind: 'taskTodoRemoved', row: { id: 10, taskId: 1 } });
  expect(removed.todos.map((todo) => todo.id)).toEqual([11]);
});

test('a plan row follows its version and its project', () => {
  const held = board({ plans: [makePlan(1, { version: 2 })] });
  expect(applyPush(held, all, { kind: 'boardPlan', row: makePlan(1, { version: 1 }) })).toBe(held);
  const moved = applyPush(held, project1, {
    kind: 'boardPlan',
    row: makePlan(1, { version: 3, projectId: 2 }),
  });
  expect(moved.plans).toEqual([]);
});

// Bug (parked ledger, "push-during-load race"): a push that lands while the first GET is out is
// dropped, or overwritten by the answer that was built before it. Tier: High (the race the board
// cache exists to close).
test('pushes that arrived during a read are laid over its answer in order, and stale ones are dropped', () => {
  const answer = board({
    tasks: [
      makeTask(1, { status: 'queued', version: 2 }),
      makeTask(2, { status: 'backlog', version: 5 }),
    ],
    todos: [makeTodo(10, 1)],
  });
  const queued: Array<BoardPush> = [
    // newer than the answer: wins
    { kind: 'task', row: makeTask(1, { status: 'inProgress', version: 3 }) },
    // older than the answer: dropped
    { kind: 'task', row: makeTask(2, { status: 'queued', version: 4 }) },
    // a step removed after the answer was built: removed again
    { kind: 'taskTodoRemoved', row: { id: 10, taskId: 1 } },
    // a card created after the answer was built
    { kind: 'task', row: makeTask(3) },
  ];
  const settled = settleLoad(answer, all, queued);
  expect(settled.tasks.map((task) => [task.id, task.status])).toEqual([
    [1, 'inProgress'],
    [2, 'backlog'],
    [3, 'backlog'],
  ]);
  expect(settled.todos).toEqual([]);
  expect(settleLoad(answer, all, [])).toBe(answer);
});
