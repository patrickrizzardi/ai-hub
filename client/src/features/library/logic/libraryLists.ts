import type { Agent, Role, Rule, Runbook } from '../api/types';

/*
 * What the Library's lists derive from the list endpoints: who uses an item, where a role is used,
 * and the search and filter-chip matches. All of it reads stored ids only.
 */

/** True when `query` (trimmed, any case) is in one of `texts`; an empty query matches all. */
export const matchesSearch = (query: string, ...texts: ReadonlyArray<string>): boolean => {
  const needle = query.trim().toLowerCase();
  return needle === '' || texts.some((text) => text.toLowerCase().includes(needle));
};

/**
 * Whether an agent gets a rule or runbook: attached by hand, or sharing a role with it and not
 * excluded. The same rule the server applies to the agent's tabs (AgentLibrary.ts), used here only
 * to count an item's agents in the sidebar.
 */
export const agentGets = (
  agent: Agent,
  kind: 'rule' | 'runbook',
  item: Rule | Runbook,
): boolean => {
  const byHand = (kind === 'rule' ? agent.ruleIds : agent.runbookIds).includes(item.id);
  const excluded = (kind === 'rule' ? agent.excludedRuleIds : agent.excludedRunbookIds).includes(
    item.id,
  );
  return byHand || (!excluded && item.roleIds.some((roleId) => agent.roleIds.includes(roleId)));
};

export const agentCount = (
  agents: ReadonlyArray<Agent>,
  kind: 'rule' | 'runbook',
  item: Rule | Runbook,
): number => agents.filter((agent) => agentGets(agent, kind, item)).length;

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/**
 * Where a role is used, as the role picker shows it: "3 agents · 6 rules · 1 runbook", "no agents
 * · 2 rules", or "on nothing yet".
 */
export const roleUsage = (
  role: Role,
  agents: ReadonlyArray<Agent>,
  rules: ReadonlyArray<Rule>,
  runbooks: ReadonlyArray<Runbook>,
): string => {
  const count = (rows: ReadonlyArray<{ roleIds: ReadonlyArray<number> }>): number =>
    rows.filter((row) => row.roleIds.includes(role.id)).length;
  const agentTotal = count(agents);
  const parts = [
    agentTotal === 0 ? 'no agents' : plural(agentTotal, 'agent'),
    ...(count(rules) > 0 ? [plural(count(rules), 'rule')] : []),
    ...(count(runbooks) > 0 ? [plural(count(runbooks), 'runbook')] : []),
  ];
  return agentTotal === 0 && parts.length === 1 ? 'on nothing yet' : parts.join(' · ');
};

/** Roles in the order the library groups use: by name, ignoring case. */
export const sortRoles = (roles: ReadonlyArray<Role>): Array<Role> =>
  [...roles].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

/** Tells a rule from a runbook: only a rule has a trigger. */
export const isRule = (item: Rule | Runbook): item is Rule => 'trigger' in item;

/** When a rule reaches the agent, in a few words for a list row. */
export const ruleScope = (rule: Rule): string => {
  if (rule.trigger.by === 'GLOB') {
    return rule.trigger.globs.join(', ');
  }
  return rule.trigger.by === 'ALWAYS' ? 'every turn' : 'picked by relevance';
};

export type AgentChip = 'all' | Agent['defaultModel'];
export type RuleChip = 'all' | Rule['trigger']['by'];
export type RunbookChip = 'all' | 'unused';

export const filterAgents = (
  agents: ReadonlyArray<Agent>,
  query: string,
  chip: AgentChip,
): Array<Agent> =>
  agents.filter(
    (agent) =>
      (chip === 'all' || agent.defaultModel === chip) &&
      matchesSearch(query, agent.name, agent.definition),
  );

export const filterRules = (
  rules: ReadonlyArray<Rule>,
  query: string,
  chip: RuleChip,
): Array<Rule> =>
  rules.filter(
    (rule) =>
      (chip === 'all' || rule.trigger.by === chip) &&
      matchesSearch(query, rule.name, rule.description),
  );

export const filterRunbooks = (
  runbooks: ReadonlyArray<Runbook>,
  agents: ReadonlyArray<Agent>,
  query: string,
  chip: RunbookChip,
): Array<Runbook> =>
  runbooks.filter(
    (runbook) =>
      (chip === 'all' || agentCount(agents, 'runbook', runbook) === 0) &&
      matchesSearch(query, runbook.name, runbook.description),
  );

/** Sidebar order: by name, ignoring case. */
export const byName = <Row extends { name: string }>(rows: ReadonlyArray<Row>): Array<Row> =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
