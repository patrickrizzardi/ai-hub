import BoardPlan from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import type { Transaction } from 'sequelize';
import type { BoardPlanPageView, TaskStatus } from '../../../shared/validation/Board';
import { sequelize } from '../../database/models';
import { publishRowUpdated } from '../library/rowUpdated';
import { BoardError } from './errors';
import { pageOfPlan, viewOfPlan } from './views';
import { defined } from './write';

/*
 * Board plans: a row (title, project, status, markdown body) that groups cards. Every write is
 * one transaction that locks the row, checks `version` (409 with the current plan) and bumps it,
 * then publishes the plan, without its body, as a rowUpdated `boardPlan` (a client refetches the
 * plan page, GET /plans/:id, when it shows one); the writer is answered with the page, body included.
 */

interface PlanFields {
  title?: string | undefined;
  status?: TaskStatus | undefined;
  projectId?: number | null | undefined;
  body?: string | undefined;
}

const assertProject = async (
  userId: number,
  projectId: number | null | undefined,
  transaction: Transaction,
): Promise<void> => {
  if (projectId === undefined || projectId === null) return;
  if ((await Project.count({ where: { id: projectId, userId }, transaction })) === 0) {
    throw new BoardError(`Project ${projectId} does not exist`, 'invalid');
  }
};

export const createPlan = async (
  userId: number,
  input: PlanFields & { title: string },
): Promise<BoardPlanPageView> => {
  const plan = await sequelize.transaction(async (transaction) => {
    await assertProject(userId, input.projectId, transaction);
    return BoardPlan.create({ ...defined(input), userId, title: input.title }, { transaction });
  });
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'boardPlan', row: viewOfPlan(plan) });
  return pageOfPlan(plan);
};

export const updatePlan = async (
  userId: number,
  id: number,
  input: PlanFields & { version: number },
): Promise<BoardPlanPageView> => {
  const plan = await sequelize.transaction(async (transaction) => {
    const locked = await BoardPlan.findOne({
      where: { id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (locked === null) throw new BoardError('Plan not found', 'notFound');
    if (locked.version !== input.version) {
      throw new BoardError('This plan changed since you loaded it', 'conflict', pageOfPlan(locked));
    }
    await assertProject(userId, input.projectId, transaction);
    const { version: _version, ...fields } = input;
    await locked.update({ ...defined(fields), version: locked.version + 1 }, { transaction });
    return locked;
  });
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'boardPlan', row: viewOfPlan(plan) });
  return pageOfPlan(plan);
};

export const findPlan = async (userId: number, id: number): Promise<BoardPlanPageView> => {
  const plan = await BoardPlan.findOne({ where: { id, userId } });
  if (plan === null) throw new BoardError('Plan not found', 'notFound');
  return pageOfPlan(plan);
};
