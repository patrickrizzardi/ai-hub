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
 * used it (the agentRules link cascades). A rule with a project (projectItems.ts) is refused roles
 * and a project that is not the user's; names stay unique across global and project rules.
 */

// The rules with the ids of their roles, the shape the API returns.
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
  // one pass for the whole list; the rows are all one user's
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

export const viewOfRule = async (row: Rule, transaction?: Transaction): Promise<RuleView> => {
  const [view] = await viewsOfRules([row], transaction);
  if (view === undefined) throw new LibraryError('No such rule', 'notFound');
  return view;
};

// GET /rules: every rule of the caller's, or with a `projectId` query only that project's (an id)
// or only the global ones ('none'): shared/validation/LibraryItem.ts ItemProjectQuerySchema.
export const findAllRules = async (userId: number, query?: unknown): Promise<Array<RuleView>> => {
  const { projectId } = v.parse(ItemProjectQuerySchema, query ?? {});
  return viewsOfRules(
    await Rule.findAll({
      where: { userId, ...(projectId === undefined ? {} : { projectId }) },
      order: [['name', 'ASC']],
    }),
  );
};

// The caller's rules as a list shows them, with no content, roles or agents read, in no particular
// order.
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
  const row = await Rule.findOne({ where: { id, userId } });
  if (row === null) throw new LibraryError('No such rule', 'notFound');
  return row;
};

export const findRule = async (userId: number, id: number): Promise<RuleView> =>
  viewOfRule(await findRuleRow(userId, id));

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

// Pass a transaction to write as part of it (transaction.ts); otherwise the save is its own.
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
      // locked first, so a save of the same rule waits, and read for the project it keeps when the
      // body leaves projectId out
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
      // a rule moved into or out of a project changes both
      tellProjectRuleWrite(transaction, userId, [current.projectId, updated.projectId]);
      return viewOfRule(updated, transaction);
    });
  } catch (error) {
    throw nameTaken('rule', error);
  }
};

// Pass a transaction to delete as part of it (an approved delete request, changes.ts).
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

// The agents that get this rule, by hand or through a shared role they have not excluded, each
// with the reason (shared/validation/ItemAgents.ts), so a client can say who uses it and warn
// before a delete removes it from all of them.
export const findRuleAgents = async (userId: number, id: number): Promise<Array<ItemAgent>> => {
  await findRuleRow(userId, id);
  return (await findItemAgents(userId, 'rule')).get(id) ?? [];
};
