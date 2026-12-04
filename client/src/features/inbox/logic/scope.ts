import type { ItemAgent } from '@shared/validation/ItemAgents';
import type {
  LibraryChangeDetail,
  RuleChangeFields,
  RunbookChangeFields,
} from '@shared/validation/LibraryChange';

/*
 * What the scope strip of a rule or runbook change says, worked out from the request's `base` and
 * `proposed` fields and the hub's reach answer (shared/validation/ChangeReach.ts). Pure functions:
 * who is reached is the hub's to say, never worked out here from roles.
 */

type RuleTrigger = RuleChangeFields['trigger'];

export type ScopedDetail = Extract<LibraryChangeDetail, { kind: 'rule' | 'runbook' }>;

/** A rule or runbook create or update: the changes the strip is drawn for. */
export const isScoped = (detail: LibraryChangeDetail): detail is ScopedDetail =>
  (detail.kind === 'rule' || detail.kind === 'runbook') && detail.operation !== 'delete';

/** What a rule or runbook is scoped by: where it applies, how agents get it, its roles. */
export interface Scope {
  /** The project it belongs to; null for a global item. */
  readonly projectId: number | null;
  /** A rule's trigger; null for a runbook, which has none. */
  readonly trigger: RuleTrigger | null;
  readonly roleIds: ReadonlyArray<number>;
}

/** The scope of one version of the item; a request filed before items had projects was global. */
export const scopeOf = (fields: RuleChangeFields | RunbookChangeFields): Scope => ({
  projectId: fields.projectId ?? null,
  trigger: 'trigger' in fields ? fields.trigger : null,
  roleIds: fields.roleIds,
});

/** Which of the three stored facts an update changes. Reaches is a fact too, told by the reach diff. */
export interface ScopeChanged {
  readonly applies: boolean;
  readonly trigger: boolean;
  readonly roles: boolean;
}

const sameSet = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean =>
  a.length === b.length && a.every((id) => b.includes(id));

const sameTrigger = (a: RuleTrigger | null, b: RuleTrigger | null): boolean => {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.by === b.by &&
    (a.by !== 'GLOB' || (b.by === 'GLOB' && a.globs.join('\n') === b.globs.join('\n')))
  );
};

/** What an update changes of the scope: `before` is the item as the request was made against it. */
export const scopeChanged = (before: Scope, after: Scope): ScopeChanged => ({
  applies: before.projectId !== after.projectId,
  trigger: !sameTrigger(before.trigger, after.trigger),
  roles: !sameSet(before.roleIds, after.roleIds),
});

/** Who the change moves: the agents that gain the item, lose it, and keep it, each by name. */
export interface ReachDiff {
  readonly gains: ReadonlyArray<ItemAgent>;
  readonly loses: ReadonlyArray<ItemAgent>;
  readonly keeps: ReadonlyArray<ItemAgent>;
}

/** O(before + after) time: the agents only after gain, only before lose, in both keep (by id). */
export const reachDiff = (
  before: ReadonlyArray<ItemAgent>,
  after: ReadonlyArray<ItemAgent>,
): ReachDiff => {
  const beforeIds = new Set(before.map((agent) => agent.id));
  const afterIds = new Set(after.map((agent) => agent.id));
  return {
    gains: after.filter((agent) => !beforeIds.has(agent.id)),
    loses: before.filter((agent) => !afterIds.has(agent.id)),
    keeps: after.filter((agent) => beforeIds.has(agent.id)),
  };
};

/** The agents one way of getting the item brings: "via engineer", "by hand", "via its project". */
export interface ReachGroup {
  readonly via: string;
  readonly names: ReadonlyArray<string>;
}

/** How an agent gets the item: its first role, else by hand, else (a project item) its project. */
const wayOf = (agent: ItemAgent): string => {
  const [first] = agent.viaRoles;
  if (first !== undefined) {
    return `via ${first.name}`;
  }
  return agent.byHand ? 'by hand' : 'via its project';
};

/**
 * O(agents) time: the reached agents grouped by how they get the item, in the order the ways first
 * appear. An agent with two roles sits under the first; one it has by hand sits under "by hand",
 * and an agent of a project item under "its project".
 */
export const reachGroups = (reached: ReadonlyArray<ItemAgent>): Array<ReachGroup> => {
  const groups = new Map<string, Array<string>>();
  for (const agent of reached) {
    const via = wayOf(agent);
    groups.set(via, [...(groups.get(via) ?? []), agent.name]);
  }
  return [...groups].map(([via, names]) => ({ via, names }));
};
