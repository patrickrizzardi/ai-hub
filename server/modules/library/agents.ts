import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import type { BUILTIN_TOOL_NAMES } from '@anthropic-ai/claude-agent-sdk';
import Agent from '../../database/models/Agent';
import AgentMcpServer from '../../database/models/AgentMcpServer';
import AgentProject from '../../database/models/AgentProject';
import AgentRole from '../../database/models/AgentRole';
import AgentRuleExclusion from '../../database/models/AgentRuleExclusion';
import AgentRunbookExclusion from '../../database/models/AgentRunbookExclusion';
import BoardGrant from '../../database/models/BoardGrant';
import Role from '../../database/models/Role';
import AgentRule from '../../database/models/AgentRule';
import AgentRunbook from '../../database/models/AgentRunbook';
import Project from '../../database/models/Project';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import type { claudeTools } from '../../../shared/validation/Claude';
import { inStatusOrder } from '../../../shared/validation/Board';
import type { TaskStatus } from '../../../shared/validation/Board';
import { AgentInputSchema, AgentUpdateSchema } from '../../../shared/validation/Agent';
import type {
  AgentDetail,
  AgentGroupProject,
  AgentSummary,
  AgentView,
} from '../../../shared/validation/Agent';
import type { ItemAgent } from '../../../shared/validation/ItemAgents';
import {
  agentRolesOf,
  agentsByItem,
  loadLibrary,
  ruleSection,
  runbookSection,
  sortedByName,
} from './agentLibrary';
import type { ItemKind } from './agentLibrary';
import { dropPlanVerifier } from '../board/plans';
import { holdChartLock } from '../org/org';
import { effectiveProjectIds, groupProjectsByAgent } from '../projects/agentAccess';
import { dropOrgVerifier } from '../org/verifiers';
import { countOwned, pushMcpServers } from '../mcp/servers';
import { LibraryError } from './errors';
import { assertNotProjectItems } from './projectItems';
import { within } from './transaction';

/*
 * A user's agents: every way to read and write them, shaped like rules.ts (see there for how
 * ownership, validation and errors work). An agent is its own row plus the roles, rules, runbooks
 * and projects it uses and the rules and runbooks it excludes (agentLibrary.ts says what they
 * add up to), so a save writes them in one transaction and every read returns them
 * (AgentView). A project link is the agent's permission to be launched in that project
 * (projects/launch.ts checks it). An update replaces the whole set of links, which makes it
 * idempotent: the same body twice leaves the same agent. The links cannot cross users: the ids are
 * checked against the caller's own rows here, and the composite foreign keys in the database
 * refuse it anyway. Its board edit access (boardGrants rows, board/grants.ts) travels on the view
 * too, and an update that names it replaces that agent's rows in the same transaction. The
 * definition and tools counts start null and are nulled by the database when either changes; the
 * count worker (countWorker.ts) fills them in. Deleting an agent also removes
 * its links and exclusions (the join tables cascade). Agent names are not unique,
 * so a save has no 'conflict' to report.
 */

// Compile-time only: every tool the hub offers must be a tool the SDK has, so an SDK rename or
// removal fails the build here instead of handing an agent a tool that does not exist.
type MustBeTrue<T extends true> = T;
export type EveryHubToolExistsInSdk = MustBeTrue<
  (typeof claudeTools)[number] extends (typeof BUILTIN_TOOL_NAMES)[number] ? true : false
>;

interface LinkRow {
  agentId: number;
}

// agentId -> the ids it links to, ascending
const idsByAgent = <T extends LinkRow>(
  links: Array<T>,
  target: (link: T) => number,
): Map<number, Array<number>> => {
  const grouped = new Map<number, Array<number>>();
  for (const link of links) {
    grouped.set(link.agentId, [...(grouped.get(link.agentId) ?? []), target(link)]);
  }
  for (const ids of grouped.values()) ids.sort((a, b) => a - b);
  return grouped;
};

// What an agent uses: the ids of its roles, rules, runbooks and projects, and of the rules and
// runbooks it excludes.
export interface AgentLinks {
  roleIds: Array<number>;
  ruleIds: Array<number>;
  runbookIds: Array<number>;
  projectIds: Array<number>;
  mcpServerIds: Array<number>;
  excludedRuleIds: Array<number>;
  excludedRunbookIds: Array<number>;
}

const toView = (
  agent: Agent,
  links: AgentLinks,
  groupProjects: Array<AgentGroupProject>,
  boardGrants: Array<TaskStatus>,
): AgentView => ({
  ...agent.get({ plain: true }),
  ...links,
  groupProjects,
  boardGrants,
});

// The statuses the agent holds a boardGrants row on, in the board's order.
const boardGrantsOf = async (
  userId: number,
  agentId: number,
  transaction: Transaction,
): Promise<Array<TaskStatus>> =>
  inStatusOrder(
    (await BoardGrant.findAll({ where: { userId, agentId }, transaction })).map(
      ({ status }) => status,
    ),
  );

// The agents as views. The reads run one after another: with a transaction they share its one
// connection, and without one the agents are few and each read is a single indexed query.
export const viewsOf = async (
  agents: Array<Agent>,
  transaction?: Transaction,
): Promise<Array<AgentView>> => {
  if (agents.length === 0) return [];
  const options = {
    where: { agentId: agents.map((agent) => agent.id) },
    ...(transaction === undefined ? {} : { transaction }),
  };
  const roles = idsByAgent(await AgentRole.findAll(options), (link) => link.roleId);
  const rules = idsByAgent(await AgentRule.findAll(options), (link) => link.ruleId);
  const runbooks = idsByAgent(await AgentRunbook.findAll(options), (link) => link.runbookId);
  const projects = idsByAgent(await AgentProject.findAll(options), (link) => link.projectId);
  const groupProjects = await groupProjectsByAgent(
    agents.map((agent) => agent.id),
    transaction,
  );
  const mcpServers = idsByAgent(await AgentMcpServer.findAll(options), (link) => link.mcpServerId);
  const excludedRules = idsByAgent(
    await AgentRuleExclusion.findAll(options),
    (link) => link.ruleId,
  );
  const excludedRunbooks = idsByAgent(
    await AgentRunbookExclusion.findAll(options),
    (link) => link.runbookId,
  );
  const grants = new Map<number, Array<TaskStatus>>();
  for (const { agentId, status } of await BoardGrant.findAll(options)) {
    grants.set(agentId, [...(grants.get(agentId) ?? []), status]);
  }
  return agents.map((agent) =>
    toView(
      agent,
      {
        roleIds: roles.get(agent.id) ?? [],
        ruleIds: rules.get(agent.id) ?? [],
        runbookIds: runbooks.get(agent.id) ?? [],
        projectIds: projects.get(agent.id) ?? [],
        mcpServerIds: mcpServers.get(agent.id) ?? [],
        excludedRuleIds: excludedRules.get(agent.id) ?? [],
        excludedRunbookIds: excludedRunbooks.get(agent.id) ?? [],
      },
      groupProjects.get(agent.id) ?? [],
      inStatusOrder(grants.get(agent.id) ?? []),
    ),
  );
};

// Throws a 'notFound' unless every id is one of the caller's own rules (or runbooks, or projects),
// and a 'conflict' when a rule or runbook attached or excluded is a project item, which reaches its
// project's sessions by itself (projectItems.ts). The counts run one after another: they share the
// transaction's one connection, and pg warns of a query issued while another is running on it (an
// error from pg 9).
export const assertOwned = async (
  userId: number,
  links: AgentLinks,
  transaction: Transaction,
): Promise<void> => {
  const roles =
    links.roleIds.length === 0
      ? 0
      : await Role.count({ where: { id: links.roleIds, userId }, transaction });
  if (roles !== links.roleIds.length) throw new LibraryError('No such role', 'notFound');
  const ruleIds = [...new Set([...links.ruleIds, ...links.excludedRuleIds])];
  const rules =
    ruleIds.length === 0 ? 0 : await Rule.count({ where: { id: ruleIds, userId }, transaction });
  if (rules !== ruleIds.length) throw new LibraryError('No such rule', 'notFound');
  await assertNotProjectItems(userId, { kind: 'rule', ids: ruleIds, use: 'attach' }, transaction);
  const runbookIds = [...new Set([...links.runbookIds, ...links.excludedRunbookIds])];
  const runbooks =
    runbookIds.length === 0
      ? 0
      : await Runbook.count({ where: { id: runbookIds, userId }, transaction });
  if (runbooks !== runbookIds.length) throw new LibraryError('No such runbook', 'notFound');
  await assertNotProjectItems(
    userId,
    { kind: 'runbook', ids: runbookIds, use: 'attach' },
    transaction,
  );
  const projects =
    links.projectIds.length === 0
      ? 0
      : await Project.count({ where: { id: links.projectIds, userId }, transaction });
  if (projects !== links.projectIds.length) throw new LibraryError('No such project', 'notFound');
  const mcpServers = await countOwned(userId, links.mcpServerIds, transaction);
  if (mcpServers !== links.mcpServerIds.length) {
    throw new LibraryError('No such MCP server', 'notFound');
  }
};

// A server's view lists the agents it is attached to, so the clients showing it hear of a change
// to those lists once it is committed (a push before the commit would read the old rows).
const pushMcpServersAfterCommit = (
  userId: number,
  serverIds: Array<number>,
  transaction: Transaction,
): void => {
  const unique = [...new Set(serverIds)];
  if (unique.length === 0) return;
  transaction.afterCommit(async () => pushMcpServers(userId, unique));
};

const replaceLinks = async (
  agentId: number,
  userId: number,
  links: AgentLinks,
  transaction: Transaction,
): Promise<void> => {
  await AgentRole.destroy({ where: { agentId }, transaction });
  await AgentRule.destroy({ where: { agentId }, transaction });
  await AgentRunbook.destroy({ where: { agentId }, transaction });
  await AgentProject.destroy({ where: { agentId }, transaction });
  await AgentMcpServer.destroy({ where: { agentId }, transaction });
  await AgentRuleExclusion.destroy({ where: { agentId }, transaction });
  await AgentRunbookExclusion.destroy({ where: { agentId }, transaction });
  await AgentRole.bulkCreate(
    links.roleIds.map((roleId) => ({ agentId, roleId, userId })),
    { transaction },
  );
  await AgentRuleExclusion.bulkCreate(
    links.excludedRuleIds.map((ruleId) => ({ agentId, ruleId, userId })),
    { transaction },
  );
  await AgentRunbookExclusion.bulkCreate(
    links.excludedRunbookIds.map((runbookId) => ({ agentId, runbookId, userId })),
    { transaction },
  );
  await AgentRule.bulkCreate(
    links.ruleIds.map((ruleId) => ({ agentId, ruleId, userId })),
    { transaction },
  );
  await AgentRunbook.bulkCreate(
    links.runbookIds.map((runbookId) => ({ agentId, runbookId, userId })),
    { transaction },
  );
  await AgentProject.bulkCreate(
    links.projectIds.map((projectId) => ({ agentId, projectId, userId })),
    { transaction },
  );
  await AgentMcpServer.bulkCreate(
    links.mcpServerIds.map((mcpServerId) => ({ agentId, mcpServerId, userId })),
    { transaction },
  );
};

export const findAllAgents = async (userId: number): Promise<Array<AgentView>> =>
  viewsOf(await Agent.findAll({ where: { userId }, order: [['name', 'ASC']] }));

export const findAgent = async (userId: number, id: number): Promise<AgentView> => {
  const agent = await Agent.findOne({ where: { id, userId } });
  if (agent === null) throw new LibraryError('No such agent', 'notFound');
  const [view] = await viewsOf([agent]);
  if (view === undefined) throw new LibraryError('No such agent', 'notFound');
  return view;
};

// Pass a transaction to write as part of it (transaction.ts); otherwise the save is its own.
export const saveAgent = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<AgentView> => {
  const {
    roleIds,
    ruleIds,
    runbookIds,
    projectIds,
    mcpServerIds,
    excludedRuleIds,
    excludedRunbookIds,
    ...fields
  } = v.parse(AgentInputSchema, input);
  const links: AgentLinks = {
    roleIds,
    ruleIds,
    runbookIds,
    projectIds,
    mcpServerIds,
    excludedRuleIds,
    excludedRunbookIds,
  };
  return within(outer, async (transaction) => {
    await assertOwned(userId, links, transaction);
    const created = await Agent.create({ ...fields, userId }, { transaction });
    await replaceLinks(created.id, userId, links, transaction);
    pushMcpServersAfterCommit(userId, links.mcpServerIds, transaction);
    // a new agent has no seat, so no group
    return toView(created, links, [], []);
  });
};

/*
 * `boardChanged` is true when the save named boardGrants and they differ from the stored rows, or named
 * boardAdmin and it differs from the stored value: the
 * route pushes the agent's row then (pushAgents), since a client's agent list may show them.
 */
export const updateAgentWithGrants = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<{ agent: AgentView; boardChanged: boolean }> => {
  const {
    roleIds,
    ruleIds,
    runbookIds,
    projectIds,
    mcpServerIds,
    excludedRuleIds,
    excludedRunbookIds,
    description,
    defaultWatch,
    boardScope,
    verifierLens,
    boardGrants,
    boardAdmin,
    ...fields
  } = v.parse(AgentUpdateSchema, input);
  return within(outer, async (transaction) => {
    // The row is locked first, so two saves of one agent run one after the other and cannot
    // interleave their delete and insert of the links; it also gives the boardAdmin the save replaces.
    const before = await Agent.findOne({
      attributes: ['boardAdmin'],
      where: { id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (before === null) throw new LibraryError('No such agent', 'notFound');
    const adminChanged = boardAdmin !== undefined && boardAdmin !== before.boardAdmin;
    // a description, defaultWatch, boardScope or verifierLens left out of the body is left as it is
    // stored; a null description or verifierLens clears it
    const [count, [updated]] = await Agent.update(
      {
        ...fields,
        ...(description === undefined ? {} : { description }),
        ...(defaultWatch === undefined ? {} : { defaultWatch }),
        ...(boardScope === undefined ? {} : { boardScope }),
        ...(verifierLens === undefined ? {} : { verifierLens }),
        ...(boardAdmin === undefined ? {} : { boardAdmin }),
      },
      { where: { id, userId }, returning: true, transaction },
    );
    if (count === 0 || updated === undefined) throw new LibraryError('No such agent', 'notFound');
    const attachedBefore = (
      await AgentMcpServer.findAll({ where: { agentId: id }, transaction })
    ).map((link) => link.mcpServerId);
    // left out of the body, the agent keeps the servers it has
    const links: AgentLinks = {
      roleIds,
      ruleIds,
      runbookIds,
      projectIds,
      mcpServerIds: mcpServerIds ?? attachedBefore,
      excludedRuleIds,
      excludedRunbookIds,
    };
    await assertOwned(userId, links, transaction);
    await replaceLinks(id, userId, links, transaction);
    const attachedChanged =
      attachedBefore.length !== links.mcpServerIds.length ||
      attachedBefore.some((serverId) => !links.mcpServerIds.includes(serverId));
    if (attachedChanged) {
      pushMcpServersAfterCommit(userId, [...attachedBefore, ...links.mcpServerIds], transaction);
    }
    const stored = await boardGrantsOf(userId, id, transaction);
    const groupProjects = (await groupProjectsByAgent([id], transaction)).get(id) ?? [];
    if (boardGrants === undefined || sameStatuses(stored, boardGrants)) {
      return { agent: toView(updated, links, groupProjects, stored), boardChanged: adminChanged };
    }
    // this agent's rows only: every other agent's grants stay as they are
    await BoardGrant.destroy({ where: { userId, agentId: id }, transaction });
    await BoardGrant.bulkCreate(
      boardGrants.map((status) => ({ userId, agentId: id, status })),
      { transaction },
    );
    return { agent: toView(updated, links, groupProjects, boardGrants), boardChanged: true };
  });
};

// Both lists are in the board's order, so equal sets are equal arrays.
const sameStatuses = (a: Array<TaskStatus>, b: Array<TaskStatus>): boolean =>
  a.length === b.length && a.every((status, index) => status === b[index]);

export const updateAgent = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<AgentView> => (await updateAgentWithGrants(userId, id, input, outer)).agent;

/*
 * Pass a transaction to delete as part of it (an approved delete request, changes.ts). Under the
 * user's chart lock, as a seat's delete is (org/org.ts): the agent's seat and lines go with it
 * through their keys, and a line PATCH that holds a line's row lock while it needs a key-share lock
 * on the seat would otherwise take those locks in the other order and deadlock. Its id leaves the
 * org's verifier list and every plan's own list in the same transaction, since nothing in the
 * database ties those lists to the agents table.
 */
export const deleteAgent = async (
  userId: number,
  id: number,
  outer?: Transaction,
): Promise<void> => {
  const removed = await within(outer, async (transaction) => {
    await holdChartLock(userId, transaction);
    const count = await Agent.destroy({ where: { id, userId }, transaction });
    if (count > 0) {
      await dropOrgVerifier(userId, id, transaction);
      await dropPlanVerifier(userId, id, transaction);
    }
    return count;
  });
  if (removed === 0) throw new LibraryError('No such agent', 'notFound');
};

// The caller's agents as a list shows them, with no links read: id, name and description, in no
// particular order.
export const findAgentList = async (
  userId: number,
): Promise<Array<Pick<AgentView, 'id' | 'name' | 'description'>>> =>
  (await Agent.findAll({ attributes: ['id', 'name', 'description'], where: { userId } })).map(
    ({ id, name, description }) => ({ id, name, description }),
  );

// The caller's agents with these ids, by name: what "used by" lists on a rule or a runbook show.
export const findAgentSummaries = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Array<AgentSummary>> => {
  if (agentIds.length === 0) return [];
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { id: agentIds, userId },
    order: [['name', 'ASC']],
  });
  return agents.map(({ id, name }) => ({ id, name }));
};

/*
 * Who gets each rule or runbook of one kind, with the reason (agentLibrary.ts: the one resolver the
 * agent's tabs use), read for the user's whole library in one pass. A project item is attached to
 * no agent: its entry is the agents that may use its project (agentAccess.ts), by name, whose sessions there it
 * reaches (shared/validation/ItemAgents.ts). Pass the transaction to read what a save has just
 * written.
 */
export const findItemAgents = async (
  userId: number,
  kind: ItemKind,
  transaction?: Transaction,
): Promise<Map<number, Array<ItemAgent>>> => {
  const options = transaction === undefined ? {} : { transaction };
  const library = await loadLibrary(userId, transaction);
  const agents = await viewsOf(await Agent.findAll({ where: { userId }, ...options }), transaction);
  const byItem = agentsByItem(library, agents, kind);
  const query = {
    attributes: ['id', 'projectId'],
    where: { userId, projectId: { [Op.ne]: null } },
    ...options,
  };
  const projectItems = kind === 'rule' ? await Rule.findAll(query) : await Runbook.findAll(query);
  const byName = sortedByName(agents);
  for (const { id, projectId } of projectItems) {
    byItem.set(id, projectId === null ? [] : agentsOfProject(byName, projectId));
  }
  return byItem;
};

// The agents that may use a project, by name as given: who a project's rule or runbook reaches
// (byHand false, no viaRoles: it reaches their sessions in that project). O(agents).
export const agentsOfProject = (agents: Array<AgentView>, projectId: number): Array<ItemAgent> =>
  agents
    .filter((agent) => effectiveProjectIds(agent).includes(projectId))
    .map((agent) => ({ id: agent.id, name: agent.name, byHand: false, viaRoles: [] }));

// The agent's detail beyond its view: its roles, and the rules and runbooks it gets with the reason
// for each (agentLibrary.ts), worked out on the server so a client never resolves roles itself.
export const findAgentLibrary = async (
  agent: AgentView,
): Promise<Pick<AgentDetail, 'roles' | 'rules' | 'runbooks'>> => {
  const library = await loadLibrary(agent.userId);
  return {
    roles: agentRolesOf(library, agent.roleIds),
    rules: ruleSection(library, agent),
    runbooks: runbookSection(library, agent),
  };
};
