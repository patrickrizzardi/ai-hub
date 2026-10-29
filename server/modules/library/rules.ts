import * as v from 'valibot';
import AgentRule from '../../database/models/AgentRule';
import Rule from '../../database/models/Rules';
import RuleRole from '../../database/models/RuleRole';
import { sequelize } from '../../database/models';
import type { Transaction } from 'sequelize';
import type { AgentSummary } from '../../../shared/validation/Agent';
import { RuleInputSchema, RuleUpdateSchema } from '../../../shared/validation/Rule';
import type { RuleView } from '../../../shared/validation/Rule';
import { findAgentSummaries } from './agents';
import { LibraryError, nameTaken } from './errors';
import { assertRolesOwned } from './roles';

/*
 * A user's rules: every way to read and write them. Every function takes the caller's userId and
 * filters on it, so a rule that belongs to someone else is a 'notFound', the same as one that does
 * not exist.
 *
 * saveRule and updateRule validate and normalize the input through the shared schema (markdown
 * whitespace, single-line name and description), so what lands in the database is what gets
 * injected, and return the row at once with its token counts null; the count worker
 * (countWorker.ts) fills them in. Invalid input throws valibot's ValiError; a name the user already
 * uses throws LibraryError ('conflict'). Deleting a rule also removes it from every agent that
 * used it (the agentRules link cascades).
 */

// The rules with the ids of their roles, the shape the API returns.
export const viewsOfRules = async (
  rows: Array<Rule>,
  transaction?: Transaction,
): Promise<Array<RuleView>> => {
  if (rows.length === 0) return [];
  const links = await RuleRole.findAll({
    where: { ruleId: rows.map((row) => row.id) },
    ...(transaction === undefined ? {} : { transaction }),
  });
  return rows.map((row) => ({
    ...row.get({ plain: true }),
    roleIds: links
      .filter((link) => link.ruleId === row.id)
      .map((link) => link.roleId)
      .sort((x, y) => x - y),
  }));
};

export const viewOfRule = async (row: Rule, transaction?: Transaction): Promise<RuleView> => {
  const [view] = await viewsOfRules([row], transaction);
  if (view === undefined) throw new LibraryError('No such rule', 'notFound');
  return view;
};

export const findAllRules = async (userId: number): Promise<Array<RuleView>> =>
  viewsOfRules(await Rule.findAll({ where: { userId }, order: [['name', 'ASC']] }));

const findRuleRow = async (userId: number, id: number): Promise<Rule> => {
  const row = await Rule.findOne({ where: { id, userId } });
  if (row === null) throw new LibraryError('No such rule', 'notFound');
  return row;
};

export const findRule = async (userId: number, id: number): Promise<RuleView> =>
  viewOfRule(await findRuleRow(userId, id));

// The rule as a row, for what only needs its text.
export const findRuleModel = findRuleRow;

// The user's rules among these ids; an id that is not the user's is simply not returned.
export const findRulesByIds = async (userId: number, ids: Array<number>): Promise<Array<Rule>> =>
  ids.length === 0 ? [] : Rule.findAll({ where: { id: ids, userId } });

// Replaces the rule's roles with these (already owned) ones.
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

export const saveRule = async (userId: number, input: unknown): Promise<RuleView> => {
  const { roleIds, ...fields } = v.parse(RuleInputSchema, input);
  try {
    return await sequelize.transaction(async (transaction) => {
      const created = await Rule.create({ ...fields, userId }, { transaction });
      await replaceRoles(userId, created.id, roleIds, transaction);
      return { ...created.get({ plain: true }), roleIds };
    });
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const updateRule = async (userId: number, id: number, input: unknown): Promise<RuleView> => {
  const { roleIds, ...fields } = v.parse(RuleUpdateSchema, input);
  try {
    return await sequelize.transaction(async (transaction) => {
      const [count, [updated]] = await Rule.update(fields, {
        where: { id, userId },
        returning: true,
        transaction,
      });
      if (count === 0 || updated === undefined) {
        throw new LibraryError('No such rule', 'notFound');
      }
      await replaceRoles(userId, id, roleIds, transaction);
      return { ...updated.get({ plain: true }), roleIds };
    });
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

export const deleteRule = async (userId: number, id: number): Promise<void> => {
  const removed = await Rule.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such rule', 'notFound');
};

// The agents that use this rule, so a client can warn before a delete removes it from all of them.
export const findRuleAgents = async (userId: number, id: number): Promise<Array<AgentSummary>> => {
  await findRuleRow(userId, id);
  const links = await AgentRule.findAll({ where: { ruleId: id, userId } });
  return findAgentSummaries(
    userId,
    links.map((link) => link.agentId),
  );
};
