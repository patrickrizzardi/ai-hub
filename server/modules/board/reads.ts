import { Op } from 'sequelize';
import type { WhereOptions } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import TaskTodo from '../../database/models/TaskTodo';
import Agent from '../../database/models/Agent';
import User from '../../database/models/User';
import type { BoardView, TaskEventView, TaskView } from '../../../shared/validation/Board';
import { BoardError } from './errors';
import { loadRollups, rollupOf } from './planRollup';
import { viewOfPlan, viewOfTodo, viewsOfTasks } from './views';

/*
 * The board's reads. `project` narrows to one project's cards and plans, `'none'` to those with no
 * project, and undefined is the global board.
 */

export const findBoard = async (
  userId: number,
  project: number | 'none' | undefined,
): Promise<BoardView> => {
  const scope = (): WhereOptions =>
    project === undefined
      ? { userId }
      : { userId, projectId: project === 'none' ? { [Op.is]: null } : project };
  const [plans, tasks] = await Promise.all([
    BoardPlan.findAll({ where: scope(), order: [['id', 'ASC']] }),
    Task.findAll({ where: scope(), order: [['id', 'ASC']] }),
  ]);
  const todos =
    tasks.length === 0
      ? []
      : await TaskTodo.findAll({
          where: { userId, taskId: { [Op.in]: tasks.map((task) => task.id) } },
          order: [
            ['taskId', 'ASC'],
            ['position', 'ASC'],
            ['id', 'ASC'],
          ],
        });
  const rollups = await loadRollups(userId);
  return {
    plans: plans.map((plan) => viewOfPlan(plan, rollupOf(rollups, plan.id))),
    tasks: await viewsOfTasks(userId, tasks),
    todos: todos.map(viewOfTodo),
  };
};

// The owner's cards that wait on the owner (blocked, blockedBy owner), the one waiting longest last.
export const findWaiting = async (userId: number): Promise<Array<TaskView>> =>
  viewsOfTasks(
    userId,
    await Task.findAll({
      where: { userId, status: 'blocked', blockedBy: 'owner' },
      order: [
        ['statusChangedAt', 'DESC'],
        ['id', 'DESC'],
      ],
    }),
  );

// A card's history, oldest first, each line with the name of who made the change.
export const findHistory = async (
  userId: number,
  taskId: number,
): Promise<Array<TaskEventView>> => {
  if ((await Task.count({ where: { id: taskId, userId } })) === 0) {
    throw new BoardError('Card not found', 'notFound');
  }
  const events = await TaskEvent.findAll({
    where: { taskId, userId },
    order: [
      ['at', 'ASC'],
      ['id', 'ASC'],
    ],
  });
  const agentIds = [
    ...new Set(
      events.flatMap((event) => (event.actorAgentId === null ? [] : [event.actorAgentId])),
    ),
  ];
  const [agents, owner] = await Promise.all([
    agentIds.length === 0
      ? []
      : Agent.findAll({ attributes: ['id', 'name'], where: { userId, id: { [Op.in]: agentIds } } }),
    User.findByPk(userId, { attributes: ['name'] }),
  ]);
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
  const nameOf = (event: TaskEvent): string | null => {
    if (event.actorKind === 'hub') return 'Hub';
    if (event.actorKind === 'owner') return owner?.name ?? null;
    return event.actorAgentId === null ? null : (agentNames.get(event.actorAgentId) ?? null);
  };
  return events.map((event) => ({
    id: event.id,
    taskId: event.taskId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorKind: event.actorKind,
    actorAgentId: event.actorAgentId,
    actorSessionId: event.actorSessionId,
    actorName: nameOf(event),
    note: event.note,
    blockedBy: event.blockedBy,
    at: event.at.toISOString(),
  }));
};
