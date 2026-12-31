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
import { oneView } from '../oneView';
import { findOwned } from '../findOwned';

type MustBeTrue<T extends true> = T;
export type EveryHubToolExistsInSdk = MustBeTrue<
  (typeof claudeTools)[number] extends (typeof BUILTIN_TOOL_NAMES)[number] ? true : false
>;

interface LinkRow {
  agentId: number;
}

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
  const agent = await findOwned(
    Agent,
    { id, userId },
    () => new LibraryError('No such agent', 'notFound'),
  );
  return oneView(viewsOf, agent, () => new LibraryError('No such agent', 'notFound'));
};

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
    return toView(created, links, [], []);
  });
};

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
    const before = await Agent.findOne({
      attributes: ['boardAdmin'],
      where: { id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (before === null) throw new LibraryError('No such agent', 'notFound');
    const adminChanged = boardAdmin !== undefined && boardAdmin !== before.boardAdmin;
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
    await BoardGrant.destroy({ where: { userId, agentId: id }, transaction });
    await BoardGrant.bulkCreate(
      boardGrants.map((status) => ({ userId, agentId: id, status })),
      { transaction },
    );
    return { agent: toView(updated, links, groupProjects, boardGrants), boardChanged: true };
  });
};

const sameStatuses = (a: Array<TaskStatus>, b: Array<TaskStatus>): boolean =>
  a.length === b.length && a.every((status, index) => status === b[index]);

export const updateAgent = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<AgentView> => (await updateAgentWithGrants(userId, id, input, outer)).agent;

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

export const findAgentList = async (
  userId: number,
): Promise<Array<Pick<AgentView, 'id' | 'name' | 'description'>>> =>
  (await Agent.findAll({ attributes: ['id', 'name', 'description'], where: { userId } })).map(
    ({ id, name, description }) => ({ id, name, description }),
  );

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

export const agentsOfProject = (agents: Array<AgentView>, projectId: number): Array<ItemAgent> =>
  agents
    .filter((agent) => effectiveProjectIds(agent).includes(projectId))
    .map((agent) => ({ id: agent.id, name: agent.name, byHand: false, viaRoles: [] }));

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
