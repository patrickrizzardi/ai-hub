import type { claudeEffort, claudeModel } from '@shared/validation/Claude';

import type { Agent } from '../api/types';

export type Model = (typeof claudeModel)[keyof typeof claudeModel];
export type Effort = (typeof claudeEffort)[keyof typeof claudeEffort];

/** What the single-agent editor holds while editing: exactly the body of PUT /agents/:id. */
export interface AgentDraft {
  readonly name: string;
  readonly definition: string;
  readonly defaultModel: Model;
  readonly defaultEffort: Effort;
  readonly tools: ReadonlyArray<string>;
  readonly roleIds: ReadonlyArray<number>;
  readonly ruleIds: ReadonlyArray<number>;
  readonly runbookIds: ReadonlyArray<number>;
  readonly projectIds: ReadonlyArray<number>;
  readonly excludedRuleIds: ReadonlyArray<number>;
  readonly excludedRunbookIds: ReadonlyArray<number>;
}

export const draftFromAgent = (agent: Agent): AgentDraft => ({
  name: agent.name,
  definition: agent.definition,
  defaultModel: agent.defaultModel,
  defaultEffort: agent.defaultEffort,
  tools: agent.tools,
  roleIds: agent.roleIds,
  ruleIds: agent.ruleIds,
  runbookIds: agent.runbookIds,
  projectIds: agent.projectIds,
  excludedRuleIds: agent.excludedRuleIds,
  excludedRunbookIds: agent.excludedRunbookIds,
});

const sameSet = <Value>(a: ReadonlyArray<Value>, b: ReadonlyArray<Value>): boolean =>
  a.length === b.length && a.every((value) => b.includes(value));

/** True when saving the draft would change the agent; list order never counts as a change. */
export const isDraftDirty = (draft: AgentDraft, agent: Agent): boolean => {
  const saved = draftFromAgent(agent);
  return (
    draft.name !== saved.name ||
    draft.definition !== saved.definition ||
    draft.defaultModel !== saved.defaultModel ||
    draft.defaultEffort !== saved.defaultEffort ||
    !sameSet(draft.tools, saved.tools) ||
    !sameSet(draft.roleIds, saved.roleIds) ||
    !sameSet(draft.ruleIds, saved.ruleIds) ||
    !sameSet(draft.runbookIds, saved.runbookIds) ||
    !sameSet(draft.projectIds, saved.projectIds) ||
    !sameSet(draft.excludedRuleIds, saved.excludedRuleIds) ||
    !sameSet(draft.excludedRunbookIds, saved.excludedRunbookIds)
  );
};

/** Adds `value` to a set or takes it out. */
export const setMember = <Value>(
  list: ReadonlyArray<Value>,
  value: Value,
  member: boolean,
): Array<Value> => {
  const without = list.filter((other) => other !== value);
  return member ? [...without, value] : without;
};

/** Adds or removes many at once, as a group checkbox does. */
export const setMembers = <Value>(
  list: ReadonlyArray<Value>,
  values: ReadonlyArray<Value>,
  member: boolean,
): Array<Value> => {
  const without = list.filter((other) => !values.includes(other));
  return member ? [...without, ...values] : without;
};

/** Why an item sits where it does in the agent's Rules or Runbooks tab, as the server grouped it. */
export type GroupKind = 'via' | 'hand' | 'available';

interface ItemLists {
  readonly attached: 'ruleIds' | 'runbookIds';
  readonly excluded: 'excludedRuleIds' | 'excludedRunbookIds';
}

const listsOf = (kind: 'rule' | 'runbook'): ItemLists =>
  kind === 'rule'
    ? ({ attached: 'ruleIds', excluded: 'excludedRuleIds' } as const)
    : ({ attached: 'runbookIds', excluded: 'excludedRunbookIds' } as const);

/**
 * Whether an item shows ticked under the draft. In a "via" group a role brings it in, so it is
 * ticked unless the agent excludes it; anywhere else it is ticked only when attached by hand.
 */
export const isItemTicked = (
  draft: AgentDraft,
  kind: 'rule' | 'runbook',
  id: number,
  group: GroupKind,
): boolean => {
  const lists = listsOf(kind);
  return group === 'via' ? !draft[lists.excluded].includes(id) : draft[lists.attached].includes(id);
};

/**
 * Ticks or unticks an item in the Rules or Runbooks tab. In a "via" group an untick excludes the
 * item from this agent only (and drops a by-hand attachment, since an item cannot be both) and a
 * tick lifts the exclusion. Elsewhere a tick attaches by hand, lifting any stored exclusion, and an
 * untick detaches it.
 */
export const toggleItem = (
  draft: AgentDraft,
  kind: 'rule' | 'runbook',
  id: number,
  group: GroupKind,
): AgentDraft => {
  const lists = listsOf(kind);
  const ticked = isItemTicked(draft, kind, id, group);
  if (group === 'via') {
    return {
      ...draft,
      [lists.attached]: ticked
        ? setMember(draft[lists.attached], id, false)
        : draft[lists.attached],
      [lists.excluded]: setMember(draft[lists.excluded], id, ticked),
    };
  }
  return {
    ...draft,
    [lists.attached]: setMember(draft[lists.attached], id, !ticked),
    [lists.excluded]: ticked ? draft[lists.excluded] : setMember(draft[lists.excluded], id, false),
  };
};
