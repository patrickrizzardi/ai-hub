import type { boardScopes, TaskStatus, watchKinds } from '@shared/validation/Board';
import {
  DEFAULT_MAX_TURNS,
  MAX_TURNS_MAX,
  MAX_TURNS_MIN,
  MaxTurnsSchema,
  VerifierLensSchema,
} from '@shared/validation/Agent';
import { claudeEffort, claudeModel } from '@shared/validation/Claude';
import * as v from 'valibot';

import type { Agent } from '../api/types';

export type Model = (typeof claudeModel)[keyof typeof claudeModel];
export type Effort = (typeof claudeEffort)[keyof typeof claudeEffort];
export type Watch = (typeof watchKinds)[number];
export type Scope = (typeof boardScopes)[number];

/** What the single-agent editor holds while editing: exactly the body of PUT /agents/:id. */
export interface AgentDraft {
  readonly name: string;
  /** What the box holds; an empty or blank one is saved as null (`descriptionBody`). */
  readonly description: string;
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
  /** What the agent hears about after it hands a card off. */
  readonly defaultWatch: Watch;
  /** Which cards the agent can see on the task board. */
  readonly boardScope: Scope;
  /** The statuses whose cards, anyone's, the agent may move and edit. */
  readonly boardGrants: ReadonlyArray<TaskStatus>;
  /** What the verifier lens box holds; an empty or blank one is saved as null (`lensBody`). */
  readonly verifierLens: string;
  /** What the Max turns box holds; an empty or blank one is saved as null (`parseMaxTurns`). */
  readonly maxTurns: string;
}

export const draftFromAgent = (agent: Agent): AgentDraft => ({
  name: agent.name,
  description: agent.description ?? '',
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
  defaultWatch: agent.defaultWatch,
  boardScope: agent.boardScope,
  boardGrants: agent.boardGrants,
  verifierLens: agent.verifierLens ?? '',
  maxTurns: agent.maxTurns === null ? '' : String(agent.maxTurns),
});

/**
 * A new agent before the user types: no name, no definition, and nothing attached. It starts on
 * sonnet at medium effort, the middle of both scales, and has no tools until the user ticks some.
 */
export const newAgentDraft = (): AgentDraft => ({
  name: '',
  description: '',
  definition: '',
  defaultModel: claudeModel.SONNET,
  defaultEffort: claudeEffort.MEDIUM,
  tools: [],
  roleIds: [],
  ruleIds: [],
  runbookIds: [],
  projectIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  defaultWatch: 'task',
  boardScope: 'reach',
  boardGrants: [],
  verifierLens: '',
  maxTurns: '',
});

/** The description as the save sends it: trimmed, and null for none. */
export const descriptionBody = (description: string): string | null =>
  description.trim() === '' ? null : description.trim();

/** The verifier lens as the save sends it: trimmed, and null for no lens. */
export const lensBody = (lens: string): string | null => (lens.trim() === '' ? null : lens.trim());

/** Why the server would refuse the lens the box holds, in the shared schema's words; null if not. */
export const lensProblem = (lens: string): string | null => {
  const body = lensBody(lens);
  if (body === null) {
    return null;
  }
  const check = v.safeParse(VerifierLensSchema, body);
  return check.success ? null : check.issues[0].message;
};

/** The one message for any Max turns text the server would refuse: out of range or not whole. */
export const MAX_TURNS_PROBLEM = `Enter a whole number from ${MAX_TURNS_MIN} to ${MAX_TURNS_MAX}, or leave it empty for the hub default, ${DEFAULT_MAX_TURNS}.`;

export type MaxTurnsParse =
  | { readonly valid: true; readonly value: number | null }
  | { readonly valid: false; readonly problem: string };

/**
 * The Max turns text as the save sends it: null for an empty or blank box (the hub default),
 * otherwise the whole number the shared schema accepts. Anything else names its problem.
 */
export const parseMaxTurns = (text: string): MaxTurnsParse => {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { valid: true, value: null };
  }
  // digits only: Number() would also take '1e2', '0x10' and '12.0'
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, problem: MAX_TURNS_PROBLEM };
  }
  const check = v.safeParse(MaxTurnsSchema, Number(trimmed));
  return check.success
    ? { valid: true, value: check.output }
    : { valid: false, problem: MAX_TURNS_PROBLEM };
};

/** Why the server would refuse the Max turns the box holds; null if it would not. */
export const maxTurnsProblem = (text: string): string | null => {
  const parsed = parseMaxTurns(text);
  return parsed.valid ? null : parsed.problem;
};

const sameSet = <Value>(a: ReadonlyArray<Value>, b: ReadonlyArray<Value>): boolean =>
  a.length === b.length && a.every((value) => b.includes(value));

const isSameDraft = (a: AgentDraft, b: AgentDraft): boolean =>
  a.name === b.name &&
  descriptionBody(a.description) === descriptionBody(b.description) &&
  a.definition === b.definition &&
  a.defaultModel === b.defaultModel &&
  a.defaultEffort === b.defaultEffort &&
  sameSet(a.tools, b.tools) &&
  sameSet(a.roleIds, b.roleIds) &&
  sameSet(a.ruleIds, b.ruleIds) &&
  sameSet(a.runbookIds, b.runbookIds) &&
  sameSet(a.projectIds, b.projectIds) &&
  sameSet(a.excludedRuleIds, b.excludedRuleIds) &&
  sameSet(a.excludedRunbookIds, b.excludedRunbookIds) &&
  a.defaultWatch === b.defaultWatch &&
  a.boardScope === b.boardScope &&
  sameSet(a.boardGrants, b.boardGrants) &&
  lensBody(a.verifierLens) === lensBody(b.verifierLens) &&
  a.maxTurns.trim() === b.maxTurns.trim();

/** True when a new agent's draft differs from the blank one. */
export const isNewAgentDirty = (draft: AgentDraft): boolean => !isSameDraft(draft, newAgentDraft());

/** True when saving the draft would change the agent; list order never counts as a change. */
export const isDraftDirty = (draft: AgentDraft, agent: Agent): boolean =>
  !isSameDraft(draft, draftFromAgent(agent));

/**
 * An unsaved edit of one agent: the draft, and the saved agent it was started from (`base`). The
 * draft is a full snapshot and a save replaces every list, so without the base an edit left open
 * while the agent changed elsewhere (a bulk save, another tab) would write the old values back.
 * `dropped` names the fields whose edit a later change elsewhere replaced.
 */
export interface AgentEdit {
  readonly base: AgentDraft;
  readonly draft: AgentDraft;
  readonly dropped: ReadonlyArray<string>;
}

type ListField =
  'roleIds' | 'ruleIds' | 'runbookIds' | 'projectIds' | 'excludedRuleIds' | 'excludedRunbookIds';

/** The saved list with what the user took out removed and what they put in added. */
const mergeList = <Value>(
  base: ReadonlyArray<Value>,
  draft: ReadonlyArray<Value>,
  saved: ReadonlyArray<Value>,
): Array<Value> => {
  const removed = base.filter((value) => !draft.includes(value));
  const added = draft.filter((value) => !base.includes(value) && !saved.includes(value));
  return [...saved.filter((value) => !removed.includes(value)), ...added];
};

/**
 * Carries an edit onto the agent as it is saved now, so a change made elsewhere is never written
 * back over. A field the user did not touch follows the saved value; a list keeps the user's
 * additions and removals on top of the saved list; a field edited in both places takes the saved
 * value (the user's edit is dropped and named in `dropped`), since the saved one is what other
 * work already relies on. An item the user attached by hand that the saved agent now excludes (or
 * the reverse) also goes to the saved side. An edit made on the saved agent is returned as it is.
 */
export const rebaseEdit = (edit: AgentEdit, agent: Agent): AgentEdit => {
  const saved = draftFromAgent(agent);
  if (isSameDraft(edit.base, saved)) {
    return edit;
  }
  const dropped = new Set(edit.dropped);
  const scalar = <Value>(
    field: keyof AgentDraft,
    label: string,
    mine: Value,
    now: Value,
  ): Value => {
    const was = edit.base[field] as Value;
    if (mine === was || mine === now) {
      return now;
    }
    if (now === was) {
      return mine;
    }
    dropped.add(label);
    return now;
  };
  const lists = (field: ListField): Array<number> =>
    mergeList(edit.base[field], edit.draft[field], saved[field]);
  const draft: AgentDraft = {
    name: scalar('name', 'name', edit.draft.name, saved.name),
    description: scalar('description', 'description', edit.draft.description, saved.description),
    definition: scalar('definition', 'definition', edit.draft.definition, saved.definition),
    defaultModel: scalar('defaultModel', 'model', edit.draft.defaultModel, saved.defaultModel),
    defaultEffort: scalar('defaultEffort', 'effort', edit.draft.defaultEffort, saved.defaultEffort),
    tools: mergeList(edit.base.tools, edit.draft.tools, saved.tools),
    roleIds: lists('roleIds'),
    ruleIds: lists('ruleIds'),
    runbookIds: lists('runbookIds'),
    projectIds: lists('projectIds'),
    excludedRuleIds: lists('excludedRuleIds'),
    excludedRunbookIds: lists('excludedRunbookIds'),
    defaultWatch: scalar(
      'defaultWatch',
      'default watch',
      edit.draft.defaultWatch,
      saved.defaultWatch,
    ),
    boardScope: scalar('boardScope', 'read access', edit.draft.boardScope, saved.boardScope),
    boardGrants: mergeList(edit.base.boardGrants, edit.draft.boardGrants, saved.boardGrants),
    verifierLens: scalar(
      'verifierLens',
      'verifier lens',
      edit.draft.verifierLens,
      saved.verifierLens,
    ),
    maxTurns: scalar('maxTurns', 'max turns', edit.draft.maxTurns, saved.maxTurns),
  };
  // an item cannot be both attached by hand and excluded: the saved agent's side stays
  const settle = (
    from: AgentDraft,
    kind: string,
    attached: 'ruleIds' | 'runbookIds',
    excluded: 'excludedRuleIds' | 'excludedRunbookIds',
  ): AgentDraft => {
    const both = from[attached].filter((id) => from[excluded].includes(id));
    if (both.length === 0) {
      return from;
    }
    dropped.add(kind);
    const savedAttached = both.filter((id) => saved[attached].includes(id));
    return {
      ...from,
      [attached]: from[attached].filter((id) => !both.includes(id) || savedAttached.includes(id)),
      [excluded]: from[excluded].filter((id) => !savedAttached.includes(id)),
    };
  };
  return {
    base: saved,
    draft: settle(
      settle(draft, 'rules', 'ruleIds', 'excludedRuleIds'),
      'runbooks',
      'runbookIds',
      'excludedRunbookIds',
    ),
    dropped: [...dropped],
  };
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
