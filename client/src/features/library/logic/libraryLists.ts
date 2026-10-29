import type { Agent, Role, Rule, Runbook } from '../api/types';

/*
 * What the Library's lists derive from the list endpoints: where a role is used and the search and
 * filter-chip matches. All of it reads stored ids and counts only; who gets a rule or runbook is
 * the server's to say (`agentCount`, GET /rules/:id/agents), never worked out here.
 */

/** True when `query` (trimmed, any case) is in one of `texts`; an empty query matches all. */
export const matchesSearch = (query: string, ...texts: ReadonlyArray<string>): boolean => {
  const needle = query.trim().toLowerCase();
  return needle === '' || texts.some((text) => text.toLowerCase().includes(needle));
};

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

export type AgentChip = 'all' | 'live' | Agent['defaultModel'];
export type RuleChip = 'all' | Rule['trigger']['by'];
export type RunbookChip = 'all' | 'unused';

export const filterAgents = (
  agents: ReadonlyArray<Agent>,
  query: string,
  chip: AgentChip,
): Array<Agent> =>
  agents.filter(
    (agent) =>
      (chip === 'all' || (chip === 'live' ? agent.live : agent.defaultModel === chip)) &&
      matchesSearch(query, agent.name, agent.description ?? '', agent.definition),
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
  query: string,
  chip: RunbookChip,
): Array<Runbook> =>
  runbooks.filter(
    (runbook) =>
      (chip === 'all' || runbook.agentCount === 0) &&
      matchesSearch(query, runbook.name, runbook.description),
  );

/** Sidebar order: by name, ignoring case. */
export const byName = <Row extends { name: string }>(rows: ReadonlyArray<Row>): Array<Row> =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
