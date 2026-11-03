import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Rule from '../../database/models/Rules';
import RuleRole from '../../database/models/RuleRole';
import Runbook from '../../database/models/Runbook';
import RunbookRole from '../../database/models/RunbookRole';
import { BulkItemRolesRequestSchema } from '../../../shared/validation/BulkItemRoles';
import type { BulkItemRolesPreview } from '../../../shared/validation/BulkItemRoles';
import type { RuleView } from '../../../shared/validation/Rule';
import type { RunbookView } from '../../../shared/validation/Runbook';
import { attachedItems, deltaOf, loadLibrary } from './agentLibrary';
import type { ItemKind, Library, LibraryItem } from './agentLibrary';
import { pushAgents } from './agentStatus';
import { viewsOf } from './agents';
import { LibraryError } from './errors';
import { assertNotProjectItems } from './projectItems';
import { publishRowUpdated } from './rowUpdated';
import { viewsOfRules } from './rules';
import { viewsOfRunbooks } from './runbooks';

/*
 * Bulk edit of the roles of rules or runbooks (shared/validation/BulkItemRoles.ts). One
 * implementation serves both kinds: a KindOps says only which table, link table and row shape a
 * kind has. The same body is reviewed (bulkItemRolesPreview, which writes nothing) and applied
 * (bulkItemRolesSave); both start from planBulk, so what the review shows is what the save does.
 *
 * The save is all or nothing: every link write of every item runs in one transaction, and the
 * items are locked in id order first, so two bulk saves, or a bulk save and a single save, run one
 * after the other and each works from the roles it finds. An unknown or foreign item or role id
 * fails the whole request with 'notFound' before anything is written, and an item that belongs to a
 * project, which takes no roles, with 'conflict' (projectItems.ts). A role change already true
 * of an item writes nothing to it, so the same request twice leaves the same items.
 *
 * After the commit every changed item is pushed as a rowUpdated, and so is every agent whose
 * prompt changes with it (its totals moved), as a count landing later is (tokenCounts.ts).
 */

interface KindOps<View extends { id: number }> {
  kind: ItemKind;
  // Locks the user's items among `ids` in id order and returns how many exist.
  lock: (userId: number, ids: Array<number>, transaction: Transaction) => Promise<number>;
  count: (userId: number, ids: Array<number>) => Promise<number>;
  items: (library: Library) => Array<LibraryItem>;
  removeLinks: (
    itemId: number,
    roleIds: Array<number>,
    transaction: Transaction,
  ) => Promise<unknown>;
  addLinks: (
    userId: number,
    itemId: number,
    roleIds: Array<number>,
    transaction: Transaction,
  ) => Promise<unknown>;
  views: (userId: number, ids: Array<number>, transaction: Transaction) => Promise<Array<View>>;
  publish: (userId: number, view: View) => void;
}

const ruleOps: KindOps<RuleView> = {
  kind: 'rule',
  lock: async (userId, ids, transaction) =>
    (
      await Rule.findAll({
        attributes: ['id'],
        where: { id: ids, userId },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
    ).length,
  count: async (userId, ids) => Rule.count({ where: { id: ids, userId } }),
  items: (library) => library.rules,
  removeLinks: async (ruleId, roleIds, transaction) =>
    RuleRole.destroy({ where: { ruleId, roleId: roleIds }, transaction }),
  addLinks: async (userId, ruleId, roleIds, transaction) =>
    RuleRole.bulkCreate(
      roleIds.map((roleId) => ({ ruleId, roleId, userId })),
      { transaction },
    ),
  views: async (userId, ids, transaction) =>
    viewsOfRules(
      await Rule.findAll({ where: { id: ids, userId }, order: [['id', 'ASC']], transaction }),
      transaction,
    ),
  publish: (userId, row) => publishRowUpdated(userId, { type: 'rowUpdated', kind: 'rule', row }),
};

const runbookOps: KindOps<RunbookView> = {
  kind: 'runbook',
  lock: async (userId, ids, transaction) =>
    (
      await Runbook.findAll({
        attributes: ['id'],
        where: { id: ids, userId },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
    ).length,
  count: async (userId, ids) => Runbook.count({ where: { id: ids, userId } }),
  items: (library) => library.runbooks,
  removeLinks: async (runbookId, roleIds, transaction) =>
    RunbookRole.destroy({ where: { runbookId, roleId: roleIds }, transaction }),
  addLinks: async (userId, runbookId, roleIds, transaction) =>
    RunbookRole.bulkCreate(
      roleIds.map((roleId) => ({ runbookId, roleId, userId })),
      { transaction },
    ),
  views: async (userId, ids, transaction) =>
    viewsOfRunbooks(
      await Runbook.findAll({ where: { id: ids, userId }, order: [['id', 'ASC']], transaction }),
      transaction,
    ),
  publish: (userId, row) => publishRowUpdated(userId, { type: 'rowUpdated', kind: 'runbook', row }),
};

interface ItemPlan {
  item: LibraryItem;
  // the roles that really change: added ones it lacks, removed ones it has
  added: Array<number>;
  removed: Array<number>;
  after: Array<number>;
  preview: BulkItemRolesPreview['items'][number];
  // agents whose prompt changes with this item
  agentIds: Array<number>;
}

// Works out each selected item's next roles and who it joins or leaves. Nothing is written.
const planBulk = async <View extends { id: number }>(
  ops: KindOps<View>,
  userId: number,
  request: unknown,
  transaction?: Transaction,
): Promise<Array<ItemPlan>> => {
  const { ids, roles } = v.parse(BulkItemRolesRequestSchema, request);
  const found =
    transaction === undefined
      ? await ops.count(userId, ids)
      : await ops.lock(userId, ids, transaction);
  if (found !== ids.length) throw new LibraryError(`No such ${ops.kind}`, 'notFound');
  // a project item takes no roles, and is not in the library the plan is made from
  await assertNotProjectItems(userId, { kind: ops.kind, ids, use: 'roles' }, transaction);

  const options = transaction === undefined ? {} : { transaction };
  const library = await loadLibrary(userId, transaction);
  const known = new Set(library.roles.map((role) => role.id));
  if ([...roles.add, ...roles.remove].some((id) => !known.has(id))) {
    throw new LibraryError('No such role', 'notFound');
  }
  const roleById = new Map(library.roles.map((role) => [role.id, role]));
  const agents = await viewsOf(await Agent.findAll({ where: { userId }, ...options }), transaction);

  const wanted = new Set(ids);
  return ops
    .items(library)
    .filter((item) => wanted.has(item.id))
    .sort((a, b) => a.id - b.id)
    .map((item) => {
      const added = roles.add.filter((id) => !item.roleIds.includes(id));
      const removed = roles.remove.filter((id) => item.roleIds.includes(id));
      const after = [...item.roleIds.filter((id) => !removed.includes(id)), ...added].sort(
        (a, b) => a - b,
      );
      // the item alone, so each agent is resolved against it with the rule every reader uses
      const gets = (roleIds: Array<number>, agent: (typeof agents)[number]): boolean =>
        attachedItems(
          { roles: library.roles, rules: [{ ...item, roleIds }], runbooks: [{ ...item, roleIds }] },
          agent,
          ops.kind,
        ).length > 0;
      const agentIds = new Set<number>();
      const changes = [
        ...added.map((id) => ({ change: 'gain' as const, id })),
        ...removed.map((id) => ({ change: 'lose' as const, id })),
      ].map(({ change, id }) => {
        const moved = agents.filter(
          (agent) =>
            agent.roleIds.includes(id) &&
            gets(item.roleIds, agent) === (change === 'lose') &&
            gets(after, agent) === (change === 'gain'),
        );
        for (const agent of moved) agentIds.add(agent.id);
        return {
          change,
          role: roleById.get(id) ?? { id, name: String(id) },
          agents: moved.map((agent) => ({
            agent: { id: agent.id, name: agent.name },
            delta: change === 'gain' ? deltaOf([item], []) : deltaOf([], [item]),
          })),
        };
      });
      return {
        item,
        added,
        removed,
        after,
        preview: { item: { id: item.id, name: item.name }, changes },
        agentIds: [...agentIds],
      };
    });
};

const save = async <View extends { id: number }>(
  ops: KindOps<View>,
  userId: number,
  request: unknown,
): Promise<{ rows: Array<View> }> => {
  const { rows, changed } = await sequelize.transaction(async (transaction) => {
    const plans = await planBulk(ops, userId, request, transaction);
    // one after another: they share the transaction's one connection, and the order is the lock order
    for (const { item, added, removed } of plans) {
      if (removed.length > 0) await ops.removeLinks(item.id, removed, transaction);
      if (added.length > 0) await ops.addLinks(userId, item.id, added, transaction);
    }
    return {
      rows: await ops.views(
        userId,
        plans.map(({ item }) => item.id),
        transaction,
      ),
      changed: plans.filter(({ added, removed }) => added.length + removed.length > 0),
    };
  });
  for (const row of rows) {
    if (changed.some(({ item }) => item.id === row.id)) ops.publish(userId, row);
  }
  pushAgents(userId, [...new Set(changed.flatMap(({ agentIds }) => agentIds))]).catch(
    (error: unknown) => console.error('Pushing the agents of a bulk role change failed', error),
  );
  return { rows };
};

const preview = async <View extends { id: number }>(
  ops: KindOps<View>,
  userId: number,
  request: unknown,
): Promise<BulkItemRolesPreview> => ({
  items: (await planBulk(ops, userId, request)).map((plan) => plan.preview),
});

// The rules or runbooks as they are after the save; the routes return them whole.
export const bulkRuleRolesSave = async (
  userId: number,
  request: unknown,
): Promise<{ rows: Array<RuleView> }> => save(ruleOps, userId, request);

export const bulkRunbookRolesSave = async (
  userId: number,
  request: unknown,
): Promise<{ rows: Array<RunbookView> }> => save(runbookOps, userId, request);

export const bulkRuleRolesPreview = async (
  userId: number,
  request: unknown,
): Promise<BulkItemRolesPreview> => preview(ruleOps, userId, request);

export const bulkRunbookRolesPreview = async (
  userId: number,
  request: unknown,
): Promise<BulkItemRolesPreview> => preview(runbookOps, userId, request);
