import TaskTodo from '../../database/models/TaskTodo';
import type { TaskTodoRemoved, TaskTodoView } from '../../../shared/validation/Board';
import { publishRowUpdated } from '../library/rowUpdated';
import { BoardError } from './errors';
import { viewOfTodo } from './views';
import { inBoardTransaction, lockTask } from './write';
import type { Write } from './write';
import { findOwned } from '../findOwned';

/*
 * A card's checklist. A todo write publishes the todo only: it does not touch the card's row, so it
 * never bumps the card's version, and an agent ticking a step never makes the owner's open edit of
 * the card stale. Adding a todo locks the card so two adds get distinct end positions.
 */

export const addTodo = async (
  userId: number,
  taskId: number,
  input: { text: string; done?: boolean | undefined; position?: number | undefined },
): Promise<TaskTodoView> => {
  const todo = await inBoardTransaction(userId, async (write) => {
    await lockTask(write, taskId);
    let { position } = input;
    if (position === undefined) {
      const last = await TaskTodo.max<number | null, TaskTodo>('position', {
        where: { taskId, userId },
        transaction: write.transaction,
      });
      position = typeof last === 'number' ? last + 1 : 0;
    }
    return TaskTodo.create(
      { taskId, userId, text: input.text, done: input.done ?? false, position },
      { transaction: write.transaction },
    );
  });
  const row = viewOfTodo(todo);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'taskTodo', row });
  return row;
};

const findTodo = async (userId: number, id: number): Promise<TaskTodo> => {
  const todo = await findOwned(
    TaskTodo,
    { id, userId },
    () => new BoardError('Todo not found', 'notFound'),
  );
  return todo;
};

export const changeTodo = async (
  userId: number,
  id: number,
  input: { text?: string | undefined; done?: boolean | undefined; position?: number | undefined },
): Promise<TaskTodoView> => {
  const todo = await findTodo(userId, id);
  await todo.update({
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.done === undefined ? {} : { done: input.done }),
    ...(input.position === undefined ? {} : { position: input.position }),
  });
  const row = viewOfTodo(todo);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'taskTodo', row });
  return row;
};

export const removeTodo = async (userId: number, id: number): Promise<TaskTodoRemoved> => {
  const todo = await findTodo(userId, id);
  await todo.destroy();
  const row = { id: todo.id, taskId: todo.taskId };
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'taskTodoRemoved', row });
  return row;
};

// What an agent's update_task does to a card's checklist: tick or untick steps, put steps first in
// the order given (the others follow in their present order), and add steps at the end.
export interface TodoChanges {
  tick?: ReadonlyArray<{ id: number; done: boolean }> | undefined;
  order?: ReadonlyArray<number> | undefined;
  add?: ReadonlyArray<string> | undefined;
}

/*
 * Applies the changes inside the caller's write, to the locked card `taskId`, and answers the
 * todos it changed, for the caller to publish once the write has committed. A step that is not on
 * the card is refused (400) before anything is written, so one bad id leaves the checklist as it was.
 */
export const applyTodoChanges = async (
  write: Write,
  taskId: number,
  changes: TodoChanges,
): Promise<Array<TaskTodoView>> => {
  const { userId, transaction } = write;
  const existing = await TaskTodo.findAll({
    where: { taskId, userId },
    order: [
      ['position', 'ASC'],
      ['id', 'ASC'],
    ],
    transaction,
  });
  const byId = new Map(existing.map((todo) => [todo.id, todo]));
  const named = [...(changes.tick ?? []).map(({ id }) => id), ...(changes.order ?? [])];
  const stray = named.find((id) => !byId.has(id));
  if (stray !== undefined) throw new BoardError(`Step ${stray} is not on this card`, 'invalid');
  const touched = new Map<number, TaskTodo>();
  for (const { id, done } of changes.tick ?? []) {
    const todo = byId.get(id);
    if (todo !== undefined && todo.done !== done) {
      await todo.update({ done }, { transaction });
      touched.set(id, todo);
    }
  }
  if (changes.order !== undefined) {
    const first = [...new Set(changes.order)];
    const sequence = [
      ...first,
      ...existing.map((todo) => todo.id).filter((id) => !first.includes(id)),
    ];
    for (const [position, id] of sequence.entries()) {
      const todo = byId.get(id);
      if (todo !== undefined && todo.position !== position) {
        await todo.update({ position }, { transaction });
        touched.set(id, todo);
      }
    }
  }
  let position = existing.reduce((end, todo) => Math.max(end, todo.position + 1), 0);
  for (const text of changes.add ?? []) {
    const created = await TaskTodo.create(
      { taskId, userId, text, done: false, position },
      { transaction },
    );
    position += 1;
    touched.set(created.id, created);
  }
  return [...touched.values()].map(viewOfTodo);
};

export const publishTodos = (userId: number, todos: ReadonlyArray<TaskTodoView>): void => {
  for (const row of todos) publishRowUpdated(userId, { type: 'rowUpdated', kind: 'taskTodo', row });
};

// A card's checklist in order.
export const findTodos = async (userId: number, taskId: number): Promise<Array<TaskTodoView>> =>
  (
    await TaskTodo.findAll({
      where: { taskId, userId },
      order: [
        ['position', 'ASC'],
        ['id', 'ASC'],
      ],
    })
  ).map(viewOfTodo);
