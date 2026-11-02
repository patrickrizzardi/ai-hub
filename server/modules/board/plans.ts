import BoardPlan from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import type { Transaction } from 'sequelize';
import type { BoardPlanView, TaskStatus } from '../../../shared/validation/Board';
import { sequelize } from '../../database/models';
import { publishRowUpdated } from '../library/rowUpdated';
import { BoardError } from './errors';
import { viewOfPlan } from './views';
import { defined } from './write';

/*
 * Board plans: a light row (title, project, status, plan file) that groups cards. Every write is
 * one transaction that locks the row, checks `version` (409 with the current plan) and bumps it,
 * then publishes the plan as a rowUpdated `boardPlan`.
 */

interface PlanFields {
  title?: string | undefined;
  status?: TaskStatus | undefined;
  projectId?: number | null | undefined;
  planFile?: string | null | undefined;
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
): Promise<BoardPlanView> => {
  const plan = await sequelize.transaction(async (transaction) => {
    await assertProject(userId, input.projectId, transaction);
    return BoardPlan.create({ ...defined(input), userId, title: input.title }, { transaction });
  });
  const row = viewOfPlan(plan);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'boardPlan', row });
  return row;
};

export const updatePlan = async (
  userId: number,
  id: number,
  input: PlanFields & { version: number },
): Promise<BoardPlanView> => {
  const plan = await sequelize.transaction(async (transaction) => {
    const locked = await BoardPlan.findOne({
      where: { id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (locked === null) throw new BoardError('Plan not found', 'notFound');
    if (locked.version !== input.version) {
      throw new BoardError('This plan changed since you loaded it', 'conflict', viewOfPlan(locked));
    }
    await assertProject(userId, input.projectId, transaction);
    const { version: _version, ...fields } = input;
    await locked.update({ ...defined(fields), version: locked.version + 1 }, { transaction });
    return locked;
  });
  const row = viewOfPlan(plan);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'boardPlan', row });
  return row;
};
