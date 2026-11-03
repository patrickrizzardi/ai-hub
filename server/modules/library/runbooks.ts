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

/*
 * A user's runbooks: every way to read and write them, shaped exactly like rules.ts (see there for
 * how ownership, validation, token counts and errors work). Deleting a runbook also removes it
 * from every agent that used it (the agentRunbooks link cascades).
 */

// The runbooks with the ids of their roles, the shape the API returns.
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
  // one pass for the whole list; the rows are all one user's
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
): Promise<RunbookView> => {
  const [view] = await viewsOfRunbooks([row], transaction);
  if (view === undefined) throw new LibraryError('No such runbook', 'notFound');
  return view;
};

// GET /runbooks, with the same `projectId` query as GET /rules (rules.ts findAllRules).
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

// The caller's runbooks as a list shows them, with no content, roles or agents read, in no
// particular order.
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
  const row = await Runbook.findOne({ where: { id, userId } });
  if (row === null) throw new LibraryError('No such runbook', 'notFound');
  return row;
};

export const findRunbook = async (userId: number, id: number): Promise<RunbookView> =>
  viewOfRunbook(await findRunbookRow(userId, id));

// The user's runbooks among these ids; an id that is not the user's is simply not returned.
export const findRunbooksByIds = async (
  userId: number,
  ids: Array<number>,
): Promise<Array<Runbook>> =>
  ids.length === 0 ? [] : Runbook.findAll({ where: { id: ids, userId } });

// Replaces the runbook's roles with these (already owned) ones.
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

// Pass a transaction to write as part of it (transaction.ts); otherwise the save is its own.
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
      // locked first, so a save of the same runbook waits, and read for the project it keeps when the
      // body leaves projectId out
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

// Pass a transaction to delete as part of it (an approved delete request, changes.ts).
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

// The agents that get this runbook, by hand or through a shared role they have not excluded, each
// with the reason (shared/validation/ItemAgents.ts), so a client can say who uses it and warn
// before a delete removes it from all of them.
export const findRunbookAgents = async (userId: number, id: number): Promise<Array<ItemAgent>> => {
  await findRunbookRow(userId, id);
  return (await findItemAgents(userId, 'runbook')).get(id) ?? [];
};
