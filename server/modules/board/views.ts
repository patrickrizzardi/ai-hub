import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import type BoardPlan from '../../database/models/BoardPlan';
import type Task from '../../database/models/Task';
import TaskDependency from '../../database/models/TaskDependency';
import type TaskTodo from '../../database/models/TaskTodo';
import type {
  BoardPlanPageView,
  BoardPlanView,
  TaskTodoView,
  TaskView,
} from '../../../shared/validation/Board';

/*
 * The wire shapes of the board's rows (shared/validation/Board.ts): dates as ISO text, a card with
 * the ids it depends on and the name of its agent. One read of the dependency and agent tables
 * serves any number of cards, so the board's list costs a fixed number of queries.
 */

export const viewOfTodo = (todo: TaskTodo): TaskTodoView => ({
  id: todo.id,
  taskId: todo.taskId,
  userId: todo.userId,
  text: todo.text,
  done: todo.done,
  position: todo.position,
  createdAt: todo.createdAt.toISOString(),
  updatedAt: todo.updatedAt.toISOString(),
});

export const viewOfPlan = (plan: BoardPlan): BoardPlanView => ({
  id: plan.id,
  userId: plan.userId,
  projectId: plan.projectId,
  title: plan.title,
  status: plan.status,
  version: plan.version,
  createdAt: plan.createdAt.toISOString(),
  updatedAt: plan.updatedAt.toISOString(),
});

export const pageOfPlan = (plan: BoardPlan): BoardPlanPageView => ({
  ...viewOfPlan(plan),
  body: plan.body,
});

// The cards as views, in the order given. `userId` scopes the reads of agents and dependencies.
export const viewsOfTasks = async (
  userId: number,
  tasks: ReadonlyArray<Task>,
  transaction?: Transaction,
): Promise<Array<TaskView>> => {
  if (tasks.length === 0) return [];
  const [dependencies, agents] = await Promise.all([
    TaskDependency.findAll({
      where: { userId, taskId: { [Op.in]: tasks.map((task) => task.id) } },
      order: [['dependsOnId', 'ASC']],
      ...(transaction === undefined ? {} : { transaction }),
    }),
    Agent.findAll({
      attributes: ['id', 'name'],
      where: {
        userId,
        id: {
          [Op.in]: tasks.flatMap((task) =>
            task.assignedAgentId === null ? [] : [task.assignedAgentId],
          ),
        },
      },
      ...(transaction === undefined ? {} : { transaction }),
    }),
  ]);
  const dependsOn = new Map<number, Array<number>>();
  for (const { taskId, dependsOnId } of dependencies) {
    dependsOn.set(taskId, [...(dependsOn.get(taskId) ?? []), dependsOnId]);
  }
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return tasks.map((task) => {
    const agentName = task.assignedAgentId === null ? undefined : names.get(task.assignedAgentId);
    return {
      id: task.id,
      userId: task.userId,
      projectId: task.projectId,
      planId: task.planId,
      title: task.title,
      notes: task.notes,
      status: task.status,
      statusChangedAt: task.statusChangedAt.toISOString(),
      assignedAgentId: task.assignedAgentId,
      assignedAgent:
        task.assignedAgentId === null || agentName === undefined
          ? null
          : { id: task.assignedAgentId, name: agentName },
      acceptedSessionId: task.acceptedSessionId,
      exitTest: task.exitTest,
      links: task.links,
      blockedBy: task.blockedBy,
      blockedReason: task.blockedReason,
      triggerKind: task.triggerKind,
      triggerText: task.triggerText,
      triggerTaskId: task.triggerTaskId,
      triggerFiredAt: task.triggerFiredAt === null ? null : task.triggerFiredAt.toISOString(),
      dependencyFlag: task.dependencyFlag,
      dependsOn: dependsOn.get(task.id) ?? [],
      version: task.version,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  });
};

export const viewOfTask = async (
  userId: number,
  task: Task,
  transaction?: Transaction,
): Promise<TaskView> => {
  const [view] = await viewsOfTasks(userId, [task], transaction);
  if (view === undefined) throw new Error('A card has no view');
  return view;
};
