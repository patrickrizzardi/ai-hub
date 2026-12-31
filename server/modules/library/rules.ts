import * as v from 'valibot';
import Rule from '../../database/models/Rules';
import RuleRole from '../../database/models/RuleRole';
import type { Transaction } from 'sequelize';
import type { ItemAgent } from '../../../shared/validation/ItemAgents';
import { ItemProjectQuerySchema } from '../../../shared/validation/LibraryItem';
import { RuleInputSchema, RuleUpdateSchema } from '../../../shared/validation/Rule';
import type { RuleView } from '../../../shared/validation/Rule';
import { findItemAgents } from './agents';
import { LibraryError, nameTaken } from './errors';
import { assertProjectItem } from './projectItems';
import { assertRolesOwned } from './roles';
import { tellProjectRuleWrite } from './ruleWrites';
import { within } from './transaction';
import { oneView } from '../oneView';
import { findOwned } from '../findOwned';

export const viewsOfRules = async (
  rows: Array<Rule>,
  transaction?: Transaction,
): Promise<Array<RuleView>> => {
  const [first] = rows;
  if (first === undefined) return [];
  const links = await RuleRole.findAll({
    where: { ruleId: rows.map((row) => row.id) },
    ...(transaction === undefined ? {} : { transaction }),
  });
  const agents = await findItemAgents(first.userId, 'rule', transaction);
  return rows.map((row) => ({
    ...row.get({ plain: true }),
    agentCount: agents.get(row.id)?.length ?? 0,
    roleIds: links
      .filter((link) => link.ruleId === row.id)
      .map((link) => link.roleId)
      .sort((x, y) => x - y),
  }));
};

export const viewOfRule = async (row: Rule, transaction?: Transaction): Promise<RuleView> =>
  oneView(
    async (rows) => viewsOfRules(rows, transaction),
    row,
    () => new LibraryError('No such rule', 'notFound'),
  );

export const findAllRules = async (userId: number, query?: unknown): Promise<Array<RuleView>> => {
  const { projectId } = v.parse(ItemProjectQuerySchema, query ?? {});
  return viewsOfRules(
    await Rule.findAll({
      where: { userId, ...(projectId === undefined ? {} : { projectId }) },
      order: [['name', 'ASC']],
    }),
  );
};

export const findRuleList = async (
  userId: number,
): Promise<Array<Pick<RuleView, 'id' | 'name' | 'description' | 'trigger' | 'projectId'>>> =>
  (
    await Rule.findAll({
      attributes: ['id', 'name', 'description', 'trigger', 'projectId'],
      where: { userId },
    })
  ).map(({ id, name, description, trigger, projectId }) => ({
    id,
    name,
    description,
    trigger,
    projectId,
  }));

const findRuleRow = async (userId: number, id: number): Promise<Rule> => {
  const row = await findOwned(
    Rule,
    { id, userId },
    () => new LibraryError('No such rule', 'notFound'),
  );
  return row;
};

export const findRule = async (userId: number, id: number): Promise<RuleView> =>
  viewOfRule(await findRuleRow(userId, id));

export const findRulesByIds = async (userId: number, ids: Array<number>): Promise<Array<Rule>> =>
  ids.length === 0 ? [] : Rule.findAll({ where: { id: ids, userId } });

const replaceRoles = async (
  userId: number,
  ruleId: number,
  roleIds: Array<number>,
  transaction: Transaction,
): Promise<void> => {
  await assertRolesOwned(userId, roleIds, transaction);
  await RuleRole.destroy({ where: { ruleId }, transaction });
  await RuleRole.bulkCreate(
    roleIds.map((roleId) => ({ ruleId, roleId, userId })),
    { transaction },
  );
};

export const saveRule = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<RuleView> => {
  const { roleIds, ...fields } = v.parse(RuleInputSchema, input);
  try {
    return await within(outer, async (transaction) => {
      await assertProjectItem(
        userId,
        { kind: 'rule', id: null, projectId: fields.projectId, roleIds },
        transaction,
      );
      const created = await Rule.create({ ...fields, userId }, { transaction });
      await replaceRoles(userId, created.id, roleIds, transaction);
      tellProjectRuleWrite(transaction, userId, [fields.projectId]);
      return viewOfRule(created, transaction);
    });
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const updateRule = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<RuleView> => {
  const { roleIds, projectId, ...fields } = v.parse(RuleUpdateSchema, input);
  try {
    return await within(outer, async (transaction) => {
      const current = await Rule.findOne({
        attributes: ['projectId'],
        where: { id, userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (current === null) throw new LibraryError('No such rule', 'notFound');
      await assertProjectItem(
        userId,
        {
          kind: 'rule',
          id,
          projectId: projectId === undefined ? current.projectId : projectId,
          roleIds,
        },
        transaction,
      );
      const [count, [updated]] = await Rule.update(
        { ...fields, ...(projectId === undefined ? {} : { projectId }) },
        {
          where: { id, userId },
          returning: true,
          transaction,
        },
      );
      if (count === 0 || updated === undefined) {
        throw new LibraryError('No such rule', 'notFound');
      }
      await replaceRoles(userId, id, roleIds, transaction);
      tellProjectRuleWrite(transaction, userId, [current.projectId, updated.projectId]);
      return viewOfRule(updated, transaction);
    });
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const deleteRule = async (
  userId: number,
  id: number,
  transaction?: Transaction,
): Promise<void> => {
  await within(transaction, async (inner) => {
    const current = await Rule.findOne({
      attributes: ['projectId'],
      where: { id, userId },
      transaction: inner,
    });
    const removed = await Rule.destroy({ where: { id, userId }, transaction: inner });
    if (removed === 0 || current === null) throw new LibraryError('No such rule', 'notFound');
    tellProjectRuleWrite(inner, userId, [current.projectId]);
  });
};

export const findRuleAgents = async (userId: number, id: number): Promise<Array<ItemAgent>> => {
  await findRuleRow(userId, id);
  return (await findItemAgents(userId, 'rule')).get(id) ?? [];
};
