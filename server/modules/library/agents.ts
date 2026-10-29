import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import type { BUILTIN_TOOL_NAMES } from '@anthropic-ai/claude-agent-sdk';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import AgentProject from '../../database/models/AgentProject';
import AgentRule from '../../database/models/AgentRule';
import AgentRunbook from '../../database/models/AgentRunbook';
import Project from '../../database/models/Project';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import type { claudeTools } from '../../../shared/validation/Claude';
import { AgentInputSchema, AgentUpdateSchema } from '../../../shared/validation/Agent';
import type { AgentSummary, AgentView } from '../../../shared/validation/Agent';
import { LibraryError } from './errors';

/*
 * A user's agents: every way to read and write them, shaped like rules.ts (see there for how
 * ownership, validation and errors work). An agent is its own row plus the rules, runbooks and
 * projects it uses, so a save writes them in one transaction and every read returns them
 * (AgentView). A project link is the agent's permission to be launched in that project
 * (projects/launch.ts checks it). An update replaces the whole set of links, which makes it
 * idempotent: the same body twice leaves the same agent. The links cannot cross users: the ids are
 * checked against the caller's own rows here, and the composite foreign keys in the database
 * refuse it anyway. The definition and tools counts start null and are nulled by the database when
 * either changes; the count worker (countWorker.ts) fills them in. Deleting an agent also removes
 * its links to rules, runbooks and projects (the join tables cascade). Agent names are not unique,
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

// What an agent uses: the ids of its rules, runbooks and projects.
interface AgentLinks {
  ruleIds: Array<number>;
  runbookIds: Array<number>;
  projectIds: Array<number>;
}

// Roles and exclusions have no tables yet: the backend work replaces the empty lists below with
// the stored ones.
const toView = (agent: Agent, links: AgentLinks): AgentView => ({
  ...agent.get({ plain: true }),
  ...links,
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
});

const viewsOf = async (agents: Array<Agent>): Promise<Array<AgentView>> => {
  if (agents.length === 0) return [];
  const agentId = agents.map((agent) => agent.id);
  const [ruleLinks, runbookLinks, projectLinks] = await Promise.all([
    AgentRule.findAll({ where: { agentId } }),
    AgentRunbook.findAll({ where: { agentId } }),
    AgentProject.findAll({ where: { agentId } }),
  ]);
  const rules = idsByAgent(ruleLinks, (link) => link.ruleId);
  const runbooks = idsByAgent(runbookLinks, (link) => link.runbookId);
  const projects = idsByAgent(projectLinks, (link) => link.projectId);
  return agents.map((agent) =>
    toView(agent, {
      ruleIds: rules.get(agent.id) ?? [],
      runbookIds: runbooks.get(agent.id) ?? [],
      projectIds: projects.get(agent.id) ?? [],
    }),
  );
};

// Throws a 'notFound' unless every id is one of the caller's own rules (or runbooks, or projects).
// The counts run one after another: they share the transaction's one connection, and pg warns of a
// query issued while another is running on it (an error from pg 9).
const assertOwned = async (
  userId: number,
  links: AgentLinks,
  transaction: Transaction,
): Promise<void> => {
  const rules =
    links.ruleIds.length === 0
      ? 0
      : await Rule.count({ where: { id: links.ruleIds, userId }, transaction });
  if (rules !== links.ruleIds.length) throw new LibraryError('No such rule', 'notFound');
  const runbooks =
    links.runbookIds.length === 0
      ? 0
      : await Runbook.count({ where: { id: links.runbookIds, userId }, transaction });
  if (runbooks !== links.runbookIds.length) throw new LibraryError('No such runbook', 'notFound');
  const projects =
    links.projectIds.length === 0
      ? 0
      : await Project.count({ where: { id: links.projectIds, userId }, transaction });
  if (projects !== links.projectIds.length) throw new LibraryError('No such project', 'notFound');
};

const replaceLinks = async (
  agentId: number,
  userId: number,
  links: AgentLinks,
  transaction: Transaction,
): Promise<void> => {
  await AgentRule.destroy({ where: { agentId }, transaction });
  await AgentRunbook.destroy({ where: { agentId }, transaction });
  await AgentProject.destroy({ where: { agentId }, transaction });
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

export const saveAgent = async (userId: number, input: unknown): Promise<AgentView> => {
  const { ruleIds, runbookIds, projectIds, ...fields } = v.parse(AgentInputSchema, input);
  const links: AgentLinks = { ruleIds, runbookIds, projectIds };
  return sequelize.transaction(async (transaction) => {
    await assertOwned(userId, links, transaction);
    const created = await Agent.create({ ...fields, userId }, { transaction });
    await replaceLinks(created.id, userId, links, transaction);
    return toView(created, links);
  });
};

export const updateAgent = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<AgentView> => {
  const { ruleIds, runbookIds, projectIds, ...fields } = v.parse(AgentUpdateSchema, input);
  const links: AgentLinks = { ruleIds, runbookIds, projectIds };
  return sequelize.transaction(async (transaction) => {
    // The update comes first: it locks the agent row, so two saves of one agent run one after the
    // other and cannot interleave their delete and insert of the links.
    const [count, [updated]] = await Agent.update(fields, {
      where: { id, userId },
      returning: true,
      transaction,
    });
    if (count === 0 || updated === undefined) throw new LibraryError('No such agent', 'notFound');
    await assertOwned(userId, links, transaction);
    await replaceLinks(id, userId, links, transaction);
    return toView(updated, links);
  });
};

export const deleteAgent = async (userId: number, id: number): Promise<void> => {
  const removed = await Agent.destroy({ where: { id, userId } });
  if (removed === 0) throw new LibraryError('No such agent', 'notFound');
};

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
