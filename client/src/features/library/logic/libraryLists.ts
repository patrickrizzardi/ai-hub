import type { SortKind, SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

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
export type RunbookChip = 'all' | 'used' | 'unused';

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
      (chip === 'all' || (chip === 'unused') === (runbook.agentCount === 0)) &&
      matchesSearch(query, runbook.name, runbook.description),
  );

/** Which rules or runbooks a list shows by where they apply: all, the global ones, or one project's. */
export type ScopeFilter = 'all' | 'global' | number;

export const inScope = (item: { readonly projectId: number | null }, scope: ScopeFilter): boolean =>
  scope === 'all' || item.projectId === (scope === 'global' ? null : scope);

/** The filter in force: one naming a project that is gone (removed since it was picked) shows all. */
export const liveScope = (
  scope: ScopeFilter,
  projects: ReadonlyArray<{ readonly id: number }> | undefined,
): ScopeFilter =>
  typeof scope === 'number' && !(projects ?? []).some((project) => project.id === scope)
    ? 'all'
    : scope;

/** Sidebar order: by name, ignoring case. */
export const byName = <Row extends { name: string }>(rows: ReadonlyArray<Row>): Array<Row> =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

/** What each trigger means, for the tag and chip that name it. */
export const triggerTips: Record<Rule['trigger']['by'], string> = {
  ALWAYS: 'In the prompt from the first message',
  GLOB: 'Sent when the agent touches a matching file',
  RELEVANCE: 'Sent with a message a model judges it applies to',
};

/** A column a list can be ordered by: how to read its cell, and whether it orders as text or number. */
export interface SortColumn<Row> {
  readonly key: string;
  readonly label: string;
  readonly kind: SortKind;
  readonly value: (row: Row) => number | string;
}

/** `rows` ordered by the active column; unsorted (or an unknown column) keeps their order. */
export const sortedBy = <Row>(
  rows: ReadonlyArray<Row>,
  columns: ReadonlyArray<SortColumn<Row>>,
  sort: SortState | null,
): Array<Row> => {
  const column = columns.find((candidate) => candidate.key === sort?.key);
  return sort === null || column === undefined
    ? [...rows]
    : sortRows(rows, column.value, column.kind, sort.direction);
};
