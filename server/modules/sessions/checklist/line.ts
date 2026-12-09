import { Op } from 'sequelize';
import TaskEvent from '../../../database/models/TaskEvent';
import TaskTodo from '../../../database/models/TaskTodo';
import type { TaskView } from '../../../../shared/validation/Board';
import type { ChecklistLine } from '../../../../shared/validation/SessionChecklist';
import { ALL_STEPS_DONE_TEXT, todoWriteLines } from './todoWrite';

const latest = (times: ReadonlyArray<string>): string =>
  times.reduce((newest, time) => (time > newest ? time : newest));

const reviewLine = (task: TaskView): ChecklistLine | null => {
  if (task.verifications.length === 0) return null;
  const round = Math.max(...task.verifications.map((verification) => verification.round));
  const current = task.verifications.filter((verification) => verification.round === round);
  const waiting = current.filter((verification) => verification.verdict === null);
  const names = (waiting.length === 0 ? current : waiting).map(
    (verification) => verification.agentName ?? `Verifier ${verification.id}`,
  );
  return {
    text:
      waiting.length === 0 ? `${names.join(', ')} done reviewing` : `${names.join(', ')} reviewing`,
    progress: { done: current.length - waiting.length, total: current.length },
    changedAt: latest(
      current.flatMap((verification) => [verification.createdAt, verification.decidedAt ?? '']),
    ),
  };
};

const blockedLine = (task: TaskView): ChecklistLine | null =>
  task.blockedReason === null || task.blockedReason === ''
    ? null
    : { text: task.blockedReason, progress: null, changedAt: task.statusChangedAt };

const checklistLines = async (
  userId: number,
  taskIds: ReadonlyArray<number>,
): Promise<Map<number, ChecklistLine>> => {
  const todos = await TaskTodo.findAll({
    where: { userId, taskId: { [Op.in]: [...taskIds] } },
    order: [
      ['taskId', 'ASC'],
      ['position', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const lines = new Map<number, ChecklistLine>();
  for (const taskId of new Set(todos.map((todo) => todo.taskId))) {
    const own = todos.filter((todo) => todo.taskId === taskId);
    const next = own.find((todo) => !todo.done);
    lines.set(taskId, {
      text: next?.text ?? ALL_STEPS_DONE_TEXT,
      progress: { done: own.filter((todo) => todo.done).length, total: own.length },
      changedAt: new Date(Math.max(...own.map((todo) => todo.updatedAt.getTime()))).toISOString(),
    });
  }
  return lines;
};

const historyLines = async (
  userId: number,
  taskIds: ReadonlyArray<number>,
): Promise<Map<number, ChecklistLine>> => {
  const events = await TaskEvent.findAll({
    where: { userId, taskId: { [Op.in]: [...taskIds] }, note: { [Op.ne]: null } },
    order: [['id', 'DESC']],
  });
  const lines = new Map<number, ChecklistLine>();
  for (const event of events) {
    if (event.note === null || event.note === '' || lines.has(event.taskId)) continue;
    lines.set(event.taskId, {
      text: event.note,
      progress: null,
      changedAt: event.at.toISOString(),
    });
  }
  return lines;
};

const settledLine = (task: TaskView): ChecklistLine | null => {
  if (task.status === 'inReview') return reviewLine(task);
  if (task.status === 'blocked') return blockedLine(task);
  return null;
};

export const linesOfTasks = async (
  userId: number,
  tasks: ReadonlyArray<TaskView>,
): Promise<Map<number, ChecklistLine>> => {
  const lines = new Map<number, ChecklistLine>();
  for (const task of tasks) {
    const line = settledLine(task);
    if (line !== null) lines.set(task.id, line);
  }
  const working = tasks.filter((task) => task.status === 'inProgress');
  if (working.length === 0) return lines;
  const [fromSessions, fromChecklists, fromHistory] = await Promise.all([
    todoWriteLines(
      working.flatMap((task) => (task.acceptedSessionId === null ? [] : [task.acceptedSessionId])),
    ),
    checklistLines(
      userId,
      working.map((task) => task.id),
    ),
    historyLines(
      userId,
      working.map((task) => task.id),
    ),
  ]);
  for (const task of working) {
    const line =
      (task.acceptedSessionId === null ? undefined : fromSessions.get(task.acceptedSessionId)) ??
      fromChecklists.get(task.id) ??
      fromHistory.get(task.id);
    if (line !== undefined) lines.set(task.id, line);
  }
  return lines;
};
