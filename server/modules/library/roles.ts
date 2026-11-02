import * as v from 'valibot';
import { col, fn } from 'sequelize';
import type { Transaction } from 'sequelize';
import Role from '../../database/models/Role';
import { RoleInputSchema } from '../../../shared/validation/Role';
import type { RoleSummary } from '../../../shared/validation/Role';
import { RoleJoinQuerySchema } from '../../../shared/validation/RoleImpact';
import type { RoleDeleteImpact, RoleJoinPreview } from '../../../shared/validation/RoleImpact';
import {
  attachedItems,
  deltaOf,
  loadLibrary,
  ruleRef,
  runbookRef,
  sortedByName,
} from './agentLibrary';
import type { ItemKind } from './agentLibrary';
import { findAllAgents } from './agents';
import { LibraryError, nameTaken } from './errors';

/*
 * A user's roles: every way to read and write them, shaped like rules.ts (see there for how
 * ownership, validation and errors work). A role's name is unique per user ignoring case, so a
 * second "QA" beside "qa" is the 'conflict' the unique index on (userId, lower(name)) reports.
 *
 * Deleting a role detaches it from every agent, rule and runbook in the one DELETE: the three link
 * tables' foreign keys cascade, so no reader ever sees the role gone and still linked. An agent's
 * exclusions are the agent's own choice and stay. deleteImpact and joinPreview answer what a change
 * would do and write nothing; both run on the rows as they are now.
 */

export const findAllRoles = async (userId: number): Promise<Array<Role>> =>
  Role.findAll({
    where: { userId },
    order: [
      [fn('lower', col('name')), 'ASC'],
      ['id', 'ASC'],
    ],
  });

export const findRole = async (userId: number, id: number): Promise<Role> => {
  const role = await Role.findOne({ where: { id, userId } });
  if (role === null) throw new LibraryError('No such role', 'notFound');
  return role;
};

// Pass a transaction to write as part of it (transaction.ts); otherwise the write is its own.
export const saveRole = async (
  userId: number,
  input: unknown,
  transaction?: Transaction,
): Promise<Role> => {
  const fields = v.parse(RoleInputSchema, input);
  try {
    return await Role.create(
      { ...fields, userId },
      transaction === undefined ? {} : { transaction },
    );
  } catch (error) {
    throw nameTaken('role', error);
  }
};

export const renameRole = async (
  userId: number,
  id: number,
  input: unknown,
  transaction?: Transaction,
): Promise<Role> => {
  const fields = v.parse(RoleInputSchema, input);
  try {
    const [count, [updated]] = await Role.update(fields, {
      where: { id, userId },
      returning: true,
      ...(transaction === undefined ? {} : { transaction }),
    });
    if (count === 0 || updated === undefined) throw new LibraryError('No such role', 'notFound');
    return updated;
  } catch (error) {
    throw nameTaken('role', error);
  }
};

// Pass a transaction to delete as part of it (an approved delete request, changes.ts).
export const deleteRole = async (
  userId: number,
  id: number,
  transaction?: Transaction,
): Promise<void> => {
  const removed = await Role.destroy({
    where: { id, userId },
    ...(transaction === undefined ? {} : { transaction }),
  });
  if (removed === 0) throw new LibraryError('No such role', 'notFound');
};

const summaryOf = (role: Role): RoleSummary => ({ id: role.id, name: role.name });

// For each agent with the role, what it would stop getting (see RoleImpact.ts).
export const roleDeleteImpact = async (userId: number, id: number): Promise<RoleDeleteImpact> => {
  const role = await findRole(userId, id);
  const [library, agents] = await Promise.all([loadLibrary(userId), findAllAgents(userId)]);
  const impacted: RoleDeleteImpact['agents'] = [];
  for (const agent of sortedByName(agents.filter((a) => a.roleIds.includes(id)))) {
    const after = { ...agent, roleIds: agent.roleIds.filter((roleId) => roleId !== id) };
    const lost = (kind: ItemKind): ReturnType<typeof attachedItems> => {
      const still = new Set(attachedItems(library, after, kind).map((item) => item.id));
      return attachedItems(library, agent, kind).filter((item) => !still.has(item.id));
    };
    const [rules, runbooks] = [lost('rule'), lost('runbook')];
    if (rules.length === 0 && runbooks.length === 0) continue;
    impacted.push({
      agent: { id: agent.id, name: agent.name },
      lostRules: rules.map(ruleRef),
      lostRunbooks: runbooks.map(runbookRef),
      delta: deltaOf([], [...rules, ...runbooks]),
    });
  }
  return { role: summaryOf(role), agents: impacted };
};

// The agents adding this role to a rule or a runbook would join to it (see RoleImpact.ts).
export const roleJoinPreview = async (
  userId: number,
  id: number,
  query: unknown,
): Promise<RoleJoinPreview> => {
  const { itemKind, itemId } = v.parse(RoleJoinQuerySchema, query);
  const role = await findRole(userId, id);
  const [library, agents] = await Promise.all([loadLibrary(userId), findAllAgents(userId)]);
  const item =
    itemId === undefined
      ? null
      : (itemKind === 'rule' ? library.rules : library.runbooks).find((i) => i.id === itemId);
  if (item === undefined) throw new LibraryError(`No such ${itemKind}`, 'notFound');

  const joined: RoleJoinPreview['agents'] = [];
  for (const agent of sortedByName(agents.filter((a) => a.roleIds.includes(id)))) {
    const ids = new Set(attachedItems(library, agent, itemKind).map((i) => i.id));
    const excluded = itemKind === 'rule' ? agent.excludedRuleIds : agent.excludedRunbookIds;
    if (item !== null && (ids.has(item.id) || excluded.includes(item.id))) continue;
    joined.push({
      agent: { id: agent.id, name: agent.name },
      // an item not saved yet has no count: nothing to add, and the figure is incomplete
      delta: item === null ? { upFront: 0, onDemand: 0, complete: false } : deltaOf([item], []),
    });
  }
  return { role: summaryOf(role), agents: joined };
};

// Throws a 'notFound' unless every id is one of the caller's own roles.
export const assertRolesOwned = async (
  userId: number,
  roleIds: Array<number>,
  transaction: Transaction,
): Promise<void> => {
  if (roleIds.length === 0) return;
  const count = await Role.count({ where: { id: roleIds, userId }, transaction });
  if (count !== roleIds.length) throw new LibraryError('No such role', 'notFound');
};
