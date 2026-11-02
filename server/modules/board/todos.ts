import TaskTodo from '../../database/models/TaskTodo';
import type { TaskTodoRemoved, TaskTodoView } from '../../../shared/validation/Board';
import { publishRowUpdated } from '../library/rowUpdated';
import { BoardError } from './errors';
import { viewOfTodo } from './views';
import { inBoardTransaction, lockTask } from './write';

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
  const todo = await TaskTodo.findOne({ where: { id, userId } });
  if (todo === null) throw new BoardError('Todo not found', 'notFound');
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
