import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import AgentProject from '../../database/models/AgentProject';
import AgentRole from '../../database/models/AgentRole';
import AgentRule from '../../database/models/AgentRule';
import AgentRuleExclusion from '../../database/models/AgentRuleExclusion';
import AgentRunbook from '../../database/models/AgentRunbook';
import AgentRunbookExclusion from '../../database/models/AgentRunbookExclusion';
import Project from '../../database/models/Project';
import type { AgentView } from '../../../shared/validation/Agent';
import { BulkAgentRequestSchema } from '../../../shared/validation/BulkAgent';
import type {
  BulkAgentChanges,
  BulkAgentPreview,
  BulkChangeEntry,
} from '../../../shared/validation/BulkAgent';
import {
  attachedItems,
  deltaOf,
  loadLibrary,
  ruleRef,
  runbookRef,
  sortedByName,
  viaRoleOf,
} from './agentLibrary';
import type { Library, LibraryItem } from './agentLibrary';
import { viewsOf } from './agents';
import { assertHostToolsAllowed } from '../hostAccess/hostToolGrant';
import { LibraryError } from './errors';
import { assertNotProjectItems } from './projectItems';

/*
 * Bulk edit of agents (shared/validation/BulkAgent.ts): the same body is reviewed (bulkPreview,
 * which writes nothing) and applied (bulkSave). Both start from planBulk, which loads the selected
 * agents and works out each one's next state with applyChanges, so what the review shows is what
 * the save does.
 *
 * The save is all or nothing: every write of every agent runs in one transaction, so a failure
 * part-way leaves no agent changed. The agents are locked in id order first, so two bulk saves, or
 * a bulk save and a single save, run one after the other and never deadlock or overwrite each
 * other's state, which each is computed from. An unknown or foreign agent, role, rule, runbook or
 * project id fails the whole request with 'notFound' before anything is written, and a rule or
 * runbook that belongs to a project with 'conflict' (projectItems.ts). A change already
 * true of an agent writes nothing to it, so the same request twice leaves the same agents.
 */

type Staged = { add: Array<number>; remove: Array<number> } | undefined;

const applyIds = (current: Array<number>, staged: Staged): Array<number> => {
  if (staged === undefined) return current;
  const next = new Set(current);
  for (const id of staged.remove) next.delete(id);
  for (const id of staged.add) next.add(id);
  return [...next].sort((a, b) => a - b);
};

// An agent's rules or runbooks after the staged hand-attach (`add`) and untick (`remove`), given
// the roles it has after this request's role changes.
const applyItems = (
  items: Array<LibraryItem>,
  roleIds: Array<number>,
  current: { hand: Array<number>; excluded: Array<number> },
  staged: Staged,
): { hand: Array<number>; excluded: Array<number> } => {
  if (staged === undefined) return current;
  const handSet = new Set(current.hand);
  const excludedSet = new Set(current.excluded);
  for (const id of staged.add) {
    handSet.add(id);
    excludedSet.delete(id);
  }
  for (const id of staged.remove) {
    handSet.delete(id);
    const item = items.find((candidate) => candidate.id === id);
    // still brought in by a role: the agent says it does not want it
    if (item?.roleIds.some((roleId) => roleIds.includes(roleId)) === true) excludedSet.add(id);
  }
  return {
    hand: [...handSet].sort((a, b) => a - b),
    excluded: [...excludedSet].sort((a, b) => a - b),
  };
};

export const applyChanges = (
  library: Library,
  agent: AgentView,
  changes: BulkAgentChanges,
): AgentView => {
  const roleIds = applyIds(agent.roleIds, changes.roles);
  const rules = applyItems(
    library.rules,
    roleIds,
    { hand: agent.ruleIds, excluded: agent.excludedRuleIds },
    changes.rules,
  );
  const runbooks = applyItems(
    library.runbooks,
    roleIds,
    { hand: agent.runbookIds, excluded: agent.excludedRunbookIds },
    changes.runbooks,
  );
  const tools = new Set(agent.tools);
  for (const tool of changes.tools?.remove ?? []) tools.delete(tool);
  for (const tool of changes.tools?.add ?? []) tools.add(tool);
  return {
    ...agent,
    defaultModel: changes.defaultModel ?? agent.defaultModel,
    defaultEffort: changes.defaultEffort ?? agent.defaultEffort,
    // plain string order, as AgentToolsSchema keeps it
    tools: [...tools].sort((a, b) => (a < b ? -1 : 1)),
    roleIds,
    ruleIds: rules.hand,
    excludedRuleIds: rules.excluded,
    runbookIds: runbooks.hand,
    excludedRunbookIds: runbooks.excluded,
    projectIds: applyIds(agent.projectIds, changes.projects),
  };
};

interface Plan {
  before: AgentView;
  after: AgentView;
}

const stagedIds = (...lists: Array<Staged>): Array<number> => [
  ...new Set(lists.flatMap((staged) => [...(staged?.add ?? []), ...(staged?.remove ?? [])])),
];

// Throws 'notFound' unless every id exists among `known` (the caller's own).
const assertKnown = (ids: Array<number>, known: ReadonlySet<number>, what: string): void => {
  if (ids.some((id) => !known.has(id))) throw new LibraryError(`No such ${what}`, 'notFound');
};

// Loads the selected agents (locked when inside a transaction, in id order) and works out each
// one's next state. Nothing is written.
const planBulk = async (
  userId: number,
  request: unknown,
  transaction?: Transaction,
): Promise<{ plans: Array<Plan>; library: Library; changes: BulkAgentChanges }> => {
  const { agentIds, changes } = v.parse(BulkAgentRequestSchema, request);
  const agents = await Agent.findAll({
    where: { id: agentIds, userId },
    order: [['id', 'ASC']],
    ...(transaction === undefined ? {} : { transaction, lock: transaction.LOCK.UPDATE }),
  });
  if (agents.length !== agentIds.length) throw new LibraryError('No such agent', 'notFound');

  // a project item is not in the library (agentLibrary.ts loadLibrary), so it is named as one
  // before it could be refused as unknown
  for (const [kind, staged] of [
    ['rule', changes.rules],
    ['runbook', changes.runbooks],
  ] as const) {
    await assertNotProjectItems(
      userId,
      { kind, ids: stagedIds(staged), use: 'attach' },
      transaction,
    );
  }
  const library = await loadLibrary(userId, transaction);
  assertKnown(stagedIds(changes.roles), new Set(library.roles.map((r) => r.id)), 'role');
  assertKnown(stagedIds(changes.rules), new Set(library.rules.map((r) => r.id)), 'rule');
  assertKnown(stagedIds(changes.runbooks), new Set(library.runbooks.map((r) => r.id)), 'runbook');
  const projectIds = stagedIds(changes.projects);
  if (projectIds.length > 0) {
    const owned = await Project.count({
      where: { id: projectIds, userId },
      ...(transaction === undefined ? {} : { transaction }),
    });
    if (owned !== projectIds.length) throw new LibraryError('No such project', 'notFound');
  }

  const views = await viewsOf(agents, transaction);
  const plans = views.map((before) => ({ before, after: applyChanges(library, before, changes) }));
  // host tools are the hub admin's alone to give, here as on a single agent's save; checked in the
  // plan so the review refuses it too and the save writes nothing
  for (const { before, after } of plans) {
    if (after.tools.join('\n') !== before.tools.join('\n')) {
      assertHostToolsAllowed(userId, after.tools);
    }
  }
  return { plans, library, changes };
};

// Makes `before` into `after` with the fewest writes: only the ids that differ are touched.
const syncSet = async (
  before: Array<number>,
  after: Array<number>,
  remove: (ids: Array<number>) => Promise<unknown>,
  add: (ids: Array<number>) => Promise<unknown>,
): Promise<void> => {
  const removed = before.filter((id) => !after.includes(id));
  const added = after.filter((id) => !before.includes(id));
  if (removed.length > 0) await remove(removed);
  if (added.length > 0) await add(added);
};

interface LinkSpec {
  from: Array<number>;
  to: Array<number>;
  remove: (ids: Array<number>) => Promise<unknown>;
  add: (ids: Array<number>) => Promise<unknown>;
}

const writePlan = async (
  userId: number,
  { before, after }: Plan,
  transaction: Transaction,
): Promise<void> => {
  const agentId = before.id;
  // only the columns that changed, so an agent the request does not touch keeps its updatedAt, and
  // the database nulls the tool count only when the tool list changed
  const fields: Partial<Pick<AgentView, 'defaultModel' | 'defaultEffort' | 'tools'>> = {};
  if (after.defaultModel !== before.defaultModel) fields.defaultModel = after.defaultModel;
  if (after.defaultEffort !== before.defaultEffort) fields.defaultEffort = after.defaultEffort;
  if (after.tools.join('\n') !== before.tools.join('\n')) fields.tools = after.tools;
  if (Object.keys(fields).length > 0) {
    await Agent.update(fields, { where: { id: agentId, userId }, transaction });
  }

  const options = { transaction };
  const links: Array<LinkSpec> = [
    {
      from: before.roleIds,
      to: after.roleIds,
      remove: async (ids: Array<number>) =>
        AgentRole.destroy({ where: { agentId, roleId: ids }, ...options }),
      add: async (ids: Array<number>) =>
        AgentRole.bulkCreate(
          ids.map((roleId) => ({ agentId, roleId, userId })),
          options,
        ),
    },
    {
      from: before.ruleIds,
      to: after.ruleIds,
      remove: async (ids: Array<number>) =>
        AgentRule.destroy({ where: { agentId, ruleId: ids }, ...options }),
      add: async (ids: Array<number>) =>
        AgentRule.bulkCreate(
          ids.map((ruleId) => ({ agentId, ruleId, userId })),
          options,
        ),
    },
    {
      from: before.runbookIds,
      to: after.runbookIds,
      remove: async (ids: Array<number>) =>
        AgentRunbook.destroy({ where: { agentId, runbookId: ids }, ...options }),
      add: async (ids: Array<number>) =>
        AgentRunbook.bulkCreate(
          ids.map((runbookId) => ({ agentId, runbookId, userId })),
          options,
        ),
    },
    {
      from: before.projectIds,
      to: after.projectIds,
      remove: async (ids: Array<number>) =>
        AgentProject.destroy({ where: { agentId, projectId: ids }, ...options }),
      add: async (ids: Array<number>) =>
        AgentProject.bulkCreate(
          ids.map((projectId) => ({ agentId, projectId, userId })),
          options,
        ),
    },
    {
      from: before.excludedRuleIds,
      to: after.excludedRuleIds,
      remove: async (ids: Array<number>) =>
        AgentRuleExclusion.destroy({ where: { agentId, ruleId: ids }, ...options }),
      add: async (ids: Array<number>) =>
        AgentRuleExclusion.bulkCreate(
          ids.map((ruleId) => ({ agentId, ruleId, userId })),
          options,
        ),
    },
    {
      from: before.excludedRunbookIds,
      to: after.excludedRunbookIds,
      remove: async (ids: Array<number>) =>
        AgentRunbookExclusion.destroy({ where: { agentId, runbookId: ids }, ...options }),
      add: async (ids: Array<number>) =>
        AgentRunbookExclusion.bulkCreate(
          ids.map((runbookId) => ({ agentId, runbookId, userId })),
          options,
        ),
    },
  ];
  for (const { from, to, remove, add } of links) await syncSet(from, to, remove, add);
};

// The agents as they are after the save; the route adds their status (agentStatus.ts) to send them.
export const bulkSave = async (
  userId: number,
  request: unknown,
): Promise<{ agents: Array<AgentView> }> =>
  sequelize.transaction(async (transaction) => {
    const { plans } = await planBulk(userId, request, transaction);
    // one after another: they share the transaction's one connection, and the order is the lock order
    for (const plan of plans) await writePlan(userId, plan, transaction);
    const agents = await Agent.findAll({
      where: { id: plans.map(({ before }) => before.id), userId },
      order: [['id', 'ASC']],
      transaction,
    });
    return { agents: await viewsOf(agents, transaction) };
  });

const entriesOf = (
  library: Library,
  projectNames: ReadonlyMap<number, string>,
  { before, after }: Plan,
): { changes: Array<BulkChangeEntry>; delta: BulkAgentPreview['agents'][number]['delta'] } => {
  const changes: Array<BulkChangeEntry> = [];
  const gained: Array<LibraryItem> = [];
  const lost: Array<LibraryItem> = [];

  for (const kind of ['rule', 'runbook'] as const) {
    const was = new Set(attachedItems(library, before, kind).map((item) => item.id));
    const is = new Set(attachedItems(library, after, kind).map((item) => item.id));
    const push = (item: LibraryItem, change: 'gain' | 'lose' | 'hand', state: AgentView): void => {
      const viaRole = viaRoleOf(library, state, kind, item);
      changes.push(
        kind === 'rule'
          ? { kind, change, ...ruleRef(item), viaRole }
          : { kind, change, ...runbookRef(item), viaRole },
      );
    };
    const items = sortedByName(kind === 'rule' ? library.rules : library.runbooks);
    const handBefore = new Set(kind === 'rule' ? before.ruleIds : before.runbookIds);
    const handAfter = new Set(kind === 'rule' ? after.ruleIds : after.runbookIds);
    for (const item of items) {
      if (is.has(item.id) && !was.has(item.id)) {
        gained.push(item);
        push(item, 'gain', after);
      } else if (was.has(item.id) && !is.has(item.id)) {
        lost.push(item);
        push(item, 'lose', before);
      } else if (was.has(item.id) && is.has(item.id) && handAfter.has(item.id)) {
        // already got through a role, and now also attached by hand: tokens do not move, but a
        // link is written, so the review names it (before's `viaRole` is the role it comes through)
        if (!handBefore.has(item.id)) push(item, 'hand', before);
      }
    }
  }

  const named = (
    kind: 'role' | 'project',
    was: Array<number>,
    is: Array<number>,
    nameOf: (id: number) => string,
  ): void => {
    const entries: Array<BulkChangeEntry> = [
      ...is
        .filter((id) => !was.includes(id))
        .map((id) => ({ kind, change: 'gain' as const, id, name: nameOf(id) })),
      ...was
        .filter((id) => !is.includes(id))
        .map((id) => ({ kind, change: 'lose' as const, id, name: nameOf(id) })),
    ];
    changes.push(...entries);
  };
  const roleNames = new Map(library.roles.map((role) => [role.id, role.name]));
  named('role', before.roleIds, after.roleIds, (id) => roleNames.get(id) ?? String(id));
  named('project', before.projectIds, after.projectIds, (id) => projectNames.get(id) ?? String(id));

  for (const name of after.tools.filter((tool) => !before.tools.includes(tool))) {
    changes.push({ kind: 'tool', change: 'gain', name });
  }
  for (const name of before.tools.filter((tool) => !after.tools.includes(tool))) {
    changes.push({ kind: 'tool', change: 'lose', name });
  }
  for (const field of ['defaultModel', 'defaultEffort'] as const) {
    if (before[field] !== after[field]) {
      changes.push({ kind: 'setting', field, from: before[field], to: after[field] });
    }
  }
  return { changes, delta: deltaOf(gained, lost) };
};

export const bulkPreview = async (userId: number, request: unknown): Promise<BulkAgentPreview> => {
  const { plans, library } = await planBulk(userId, request);
  const projectIds = [
    ...new Set(plans.flatMap(({ before, after }) => [...before.projectIds, ...after.projectIds])),
  ];
  const projects =
    projectIds.length === 0
      ? []
      : await Project.findAll({ attributes: ['id', 'name'], where: { id: projectIds, userId } });
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  return {
    agents: plans.map((plan) => ({
      agent: { id: plan.before.id, name: plan.before.name },
      ...entriesOf(library, projectNames, plan),
    })),
  };
};
