import * as v from 'valibot';
import Runbook from '../../database/models/Runbook';
import RunbookRole from '../../database/models/RunbookRole';
import type { Transaction } from 'sequelize';
import type { ItemAgent } from '../../../shared/validation/ItemAgents';
import { ItemProjectQuerySchema } from '../../../shared/validation/LibraryItem';
import { RunbookInputSchema, RunbookUpdateSchema } from '../../../shared/validation/Runbook';
import type { RunbookView } from '../../../shared/validation/Runbook';
import { findItemAgents } from './agents';
import { LibraryError, nameTaken } from './errors';
import { assertProjectItem } from './projectItems';
import { assertRolesOwned } from './roles';
import { within } from './transaction';
import { oneView } from '../oneView';
import { findOwned } from '../findOwned';

export const viewsOfRunbooks = async (
  rows: Array<Runbook>,
  transaction?: Transaction,
): Promise<Array<RunbookView>> => {
  const [first] = rows;
  if (first === undefined) return [];
  const links = await RunbookRole.findAll({
    where: { runbookId: rows.map((row) => row.id) },
    ...(transaction === undefined ? {} : { transaction }),
  });
  const agents = await findItemAgents(first.userId, 'runbook', transaction);
  return rows.map((row) => ({
    ...row.get({ plain: true }),
    agentCount: agents.get(row.id)?.length ?? 0,
    roleIds: links
      .filter((link) => link.runbookId === row.id)
      .map((link) => link.roleId)
      .sort((x, y) => x - y),
  }));
};

export const viewOfRunbook = async (
  row: Runbook,
  transaction?: Transaction,
): Promise<RunbookView> =>
  oneView(
    async (rows) => viewsOfRunbooks(rows, transaction),
    row,
    () => new LibraryError('No such runbook', 'notFound'),
  );

export const findAllRunbooks = async (
  userId: number,
  query?: unknown,
): Promise<Array<RunbookView>> => {
  const { projectId } = v.parse(ItemProjectQuerySchema, query ?? {});
  return viewsOfRunbooks(
    await Runbook.findAll({
      where: { userId, ...(projectId === undefined ? {} : { projectId }) },
      order: [['name', 'ASC']],
    }),
  );
};

export const findRunbookList = async (
  userId: number,
): Promise<Array<Pick<RunbookView, 'id' | 'name' | 'description' | 'projectId'>>> =>
  (
    await Runbook.findAll({
      attributes: ['id', 'name', 'description', 'projectId'],
      where: { userId },
    })
  ).map(({ id, name, description, projectId }) => ({ id, name, description, projectId }));

const findRunbookRow = async (userId: number, id: number): Promise<Runbook> => {
  const row = await findOwned(
    Runbook,
    { id, userId },
    () => new LibraryError('No such runbook', 'notFound'),
  );
  return row;
};

export const findRunbook = async (userId: number, id: number): Promise<RunbookView> =>
  viewOfRunbook(await findRunbookRow(userId, id));

export const findRunbooksByIds = async (
  userId: number,
  ids: Array<number>,
): Promise<Array<Runbook>> =>
  ids.length === 0 ? [] : Runbook.findAll({ where: { id: ids, userId } });

const replaceRoles = async (
  userId: number,
  runbookId: number,
  roleIds: Array<number>,
  transaction: Transaction,
): Promise<void> => {
  await assertRolesOwned(userId, roleIds, transaction);
  await RunbookRole.destroy({ where: { runbookId }, transaction });
  await RunbookRole.bulkCreate(
    roleIds.map((roleId) => ({ runbookId, roleId, userId })),
    { transaction },
  );
};

export const saveRunbook = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<RunbookView> => {
  const { roleIds, ...fields } = v.parse(RunbookInputSchema, input);
  try {
    return await within(outer, async (transaction) => {
      await assertProjectItem(
        userId,
        { kind: 'runbook', id: null, projectId: fields.projectId, roleIds },
        transaction,
      );
      const created = await Runbook.create({ ...fields, userId }, { transaction });
      await replaceRoles(userId, created.id, roleIds, transaction);
      return viewOfRunbook(created, transaction);
    });
  } catch (error) {
    throw nameTaken('runbook', error);
  }
};

export const updateRunbook = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<RunbookView> => {
  const { roleIds, projectId, ...fields } = v.parse(RunbookUpdateSchema, input);
  try {
    return await within(outer, async (transaction) => {
      const current = await Runbook.findOne({
        attributes: ['projectId'],
        where: { id, userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (current === null) throw new LibraryError('No such runbook', 'notFound');
      await assertProjectItem(
        userId,
        {
          kind: 'runbook',
          id,
          projectId: projectId === undefined ? current.projectId : projectId,
          roleIds,
        },
        transaction,
      );
      const [count, [updated]] = await Runbook.update(
        { ...fields, ...(projectId === undefined ? {} : { projectId }) },
        {
          where: { id, userId },
          returning: true,
          transaction,
        },
      );
      if (count === 0 || updated === undefined) {
        throw new LibraryError('No such runbook', 'notFound');
      }
      await replaceRoles(userId, id, roleIds, transaction);
      return viewOfRunbook(updated, transaction);
    });
  } catch (error) {
    throw nameTaken('runbook', error);
  }
};

export const deleteRunbook = async (
  userId: number,
  id: number,
  transaction?: Transaction,
): Promise<void> => {
  const removed = await Runbook.destroy({
    where: { id, userId },
    ...(transaction === undefined ? {} : { transaction }),
  });
  if (removed === 0) throw new LibraryError('No such runbook', 'notFound');
};

export const findRunbookAgents = async (userId: number, id: number): Promise<Array<ItemAgent>> => {
  await findRunbookRow(userId, id);
  return (await findItemAgents(userId, 'runbook')).get(id) ?? [];
};
