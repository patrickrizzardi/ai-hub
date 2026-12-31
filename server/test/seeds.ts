/*
 * Library seeds for the harness (harness.ts newRole, newRule, newRunbook and the links of newAgent):
 * each one insert, skipping the endpoint's checks, so a seed must be a valid row. The models are
 * imported inside the functions, after the harness has set the environment they read.
 */

import type { SessionCreationAttributes } from '../../shared/validation/Session';

export type SessionSeedFields = Partial<
  Omit<SessionCreationAttributes, 'id' | 'userId' | 'accountId'>
>;

export const seedSession = async (
  userId: number,
  accountId: number,
  fields: SessionSeedFields = {},
): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({ id, accountId, userId, ...fields });
  return id;
};

export const seedRole = async (userId: number, name: string): Promise<number> => {
  const { default: Role } = await import('../database/models/Role');
  return (await Role.create({ userId, name })).id;
};

export const seedRule = async (
  userId: number,
  {
    roleIds = [],
    ...fields
  }: {
    name: string;
    description: string;
    content: string;
    trigger: object;
    roleIds?: Array<number>;
    projectId?: number;
  },
): Promise<number> => {
  const { default: Rule } = await import('../database/models/Rules');
  const { default: RuleRole } = await import('../database/models/RuleRole');
  const rule = await Rule.create({
    userId,
    ...fields,
    trigger: fields.trigger as never,
    headerTokens: null,
    contentTokens: null,
  });
  await RuleRole.bulkCreate(roleIds.map((roleId) => ({ ruleId: rule.id, roleId, userId })));
  return rule.id;
};

export const seedRunbook = async (
  userId: number,
  {
    roleIds = [],
    ...fields
  }: {
    name: string;
    description: string;
    content: string;
    roleIds?: Array<number>;
    projectId?: number;
  },
): Promise<number> => {
  const { default: Runbook } = await import('../database/models/Runbook');
  const { default: RunbookRole } = await import('../database/models/RunbookRole');
  const runbook = await Runbook.create({
    userId,
    ...fields,
    headerTokens: null,
    contentTokens: null,
  });
  await RunbookRole.bulkCreate(
    roleIds.map((roleId) => ({ runbookId: runbook.id, roleId, userId })),
  );
  return runbook.id;
};

// An agent's links to roles, rules, runbooks and excluded rules, one insert each.
export const seedAgentLibrary = async (
  userId: number,
  agentId: number,
  links: {
    roleIds: Array<number>;
    ruleIds: Array<number>;
    runbookIds: Array<number>;
    excludedRuleIds: Array<number>;
  },
): Promise<void> => {
  const [
    { default: AgentRole },
    { default: AgentRule },
    { default: AgentRunbook },
    { default: AgentRuleExclusion },
  ] = await Promise.all([
    import('../database/models/AgentRole'),
    import('../database/models/AgentRule'),
    import('../database/models/AgentRunbook'),
    import('../database/models/AgentRuleExclusion'),
  ]);
  await Promise.all([
    AgentRole.bulkCreate(links.roleIds.map((roleId) => ({ agentId, roleId, userId }))),
    AgentRule.bulkCreate(links.ruleIds.map((ruleId) => ({ agentId, ruleId, userId }))),
    AgentRunbook.bulkCreate(links.runbookIds.map((runbookId) => ({ agentId, runbookId, userId }))),
    AgentRuleExclusion.bulkCreate(
      links.excludedRuleIds.map((ruleId) => ({ agentId, ruleId, userId })),
    ),
  ]);
};

export const newAgents = async (user: number, names: Array<string>): Promise<Array<number>> => {
  const { default: Agent } = await import('../database/models/Agent');
  const made = await Agent.bulkCreate(
    names.map((name) => ({
      userId: user,
      name,
      description: null,
      definition: `You are ${name}.`,
      defaultModel: 'haiku' as const,
      defaultEffort: 'low' as const,
    })),
  );
  return made.map((agent) => Number(agent.id));
};

interface AgentBody {
  name: string;
  definition: string;
  defaultModel: string;
  defaultEffort: string;
  tools: Array<string>;
  ruleIds: Array<number>;
  runbookIds: Array<number>;
  roleIds: Array<number>;
  excludedRuleIds: Array<number>;
  excludedRunbookIds: Array<number>;
  projectIds: Array<number>;
}

export const agentBody = (
  overrides: { name: string } & Partial<Omit<AgentBody, 'name'>>,
): AgentBody => ({
  definition: `You are ${overrides.name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools: ['Read'],
  ruleIds: [],
  runbookIds: [],
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  projectIds: [],
  ...overrides,
});
