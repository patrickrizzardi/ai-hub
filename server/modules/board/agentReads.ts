import { Op } from 'sequelize';
import type { WhereOptions } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import Task from '../../database/models/Task';
import type {
  BoardPlanPageView,
  BoardPlanView,
  TaskEventView,
  TaskStatus,
  TaskTodoView,
  TaskView,
} from '../../../shared/validation/Board';
import { agentMayUseProject } from '../projects/agentAccess';
import { BoardError } from './errors';
import { findPlan } from './plans';
import { findHistory } from './reads';
import { findTodos } from './todos';
import { loadRollups, rollupOf } from './planRollup';
import { viewOfPlan, viewOfTask, viewsOfTasks } from './views';
import { assertSees, sightOf } from './visibility';
import { findOwned } from '../findOwned';

/*
 * What an agent reads of the board (read_board, read_task): only the cards it sees
 * (visibility.ts). A card it does not see is "not found", exactly as a missing one. The plans are
 * the user's plans in the project filter, without the cancelled ones (counted instead;
 * agentPlans.ts readCancelledPlans lists them), except that a planId filter answers that plan
 * whatever its status. read_plan reads the plan page the owner's GET /plans/:id answers (plans.ts
 * findPlan), only for a plan in a project attached to the agent; any other plan answers "Plan not
 * found", as a missing one does.
 */

export interface BoardFilter {
  projectId?: number | 'none' | undefined;
  planId?: number | undefined;
  status?: TaskStatus | undefined;
}

export interface AgentBoard {
  plans: Array<BoardPlanView>;
  // the cancelled plans left out of `plans`; 0 with a planId filter
  cancelledPlans: number;
  // the visible cards matching the filter, by id; without a `status` filter the closed ones (done,
  // cancelled) are left out and counted
  tasks: Array<TaskView>;
  closed: number;
  // the statuses the agent holds a grant on
  granted: Array<TaskStatus>;
}

const CLOSED: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];

export const readBoardAs = async (
  userId: number,
  agentId: number,
  filter: BoardFilter,
  sessionId?: string,
): Promise<AgentBoard> => {
  const sight = await sightOf(userId, agentId, sessionId);
  const scope: WhereOptions = {
    userId,
    ...(filter.projectId === undefined
      ? {}
      : { projectId: filter.projectId === 'none' ? { [Op.is]: null } : filter.projectId }),
  };
  const visible = { id: { [Op.in]: [...sight.ids] } };
  const [plans, cancelledPlans, tasks, closed] = await Promise.all([
    BoardPlan.findAll({
      where:
        filter.planId === undefined
          ? { ...scope, status: { [Op.ne]: 'cancelled' } }
          : { ...scope, id: filter.planId },
      order: [['id', 'ASC']],
    }),
    filter.planId === undefined ? BoardPlan.count({ where: { ...scope, status: 'cancelled' } }) : 0,
    Task.findAll({
      where: {
        ...scope,
        ...visible,
        ...(filter.planId === undefined ? {} : { planId: filter.planId }),
        ...(filter.status === undefined
          ? { status: { [Op.notIn]: [...CLOSED] } }
          : { status: filter.status }),
      },
      order: [['id', 'ASC']],
    }),
    filter.status === undefined
      ? Task.count({
          where: {
            ...scope,
            ...visible,
            ...(filter.planId === undefined ? {} : { planId: filter.planId }),
            status: { [Op.in]: [...CLOSED] },
          },
        })
      : 0,
  ]);
  const rollups = await loadRollups(userId);
  return {
    plans: plans.map((plan) => viewOfPlan(plan, rollupOf(rollups, plan.id))),
    cancelledPlans,
    tasks: await viewsOfTasks(userId, tasks),
    closed,
    granted: [...sight.granted],
  };
};

export interface AgentTaskDetail {
  task: TaskView;
  // the cards it waits on; the title is left out for a card the agent does not itself see
  dependencies: Array<{ id: number; status: TaskStatus; title: string | null }>;
  todos: Array<TaskTodoView>;
  history: Array<TaskEventView>;
  granted: Array<TaskStatus>;
}

export const readTaskAs = async (
  userId: number,
  agentId: number,
  taskId: number,
  sessionId?: string,
): Promise<AgentTaskDetail> => {
  const sight = await assertSees(userId, agentId, taskId, sessionId);
  const row = await findOwned(
    Task,
    { id: taskId, userId },
    () => new BoardError('Card not found', 'notFound'),
  );
  const task = await viewOfTask(userId, row);
  const [needed, todos, history] = await Promise.all([
    task.dependsOn.length === 0
      ? []
      : Task.findAll({
          attributes: ['id', 'status', 'title'],
          where: { userId, id: { [Op.in]: task.dependsOn } },
          order: [['id', 'ASC']],
        }),
    findTodos(userId, taskId),
    findHistory(userId, taskId),
  ]);
  return {
    task,
    dependencies: needed.map(({ id, status, title }) => ({
      id,
      status,
      title: sight.ids.has(id) ? title : null,
    })),
    todos,
    history,
    granted: [...sight.granted],
  };
};

// A plan in a project the agent may not use (by hand or through its org group) is not found.
export const readPlanAs = async (
  userId: number,
  agentId: number,
  planId: number,
): Promise<BoardPlanPageView> => {
  const page = await findPlan(userId, planId);
  if (!(await agentMayUseProject(userId, agentId, page.projectId))) {
    throw new BoardError('Plan not found', 'notFound');
  }
  return page;
};
