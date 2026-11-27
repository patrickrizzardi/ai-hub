import { expect, test } from 'bun:test';

import type { Agent } from '../api/types';
import type { AgentDraft, GroupKind } from './agentDraft';
import { draftFromAgent, rebaseEdit, toggleItem } from './agentDraft';

const draft = (ruleIds: Array<number>, excludedRuleIds: Array<number>): AgentDraft => ({
  name: 'executor',
  description: '',
  definition: '',
  defaultModel: 'opus',
  defaultEffort: 'high',
  tools: [],
  roleIds: [1],
  ruleIds,
  runbookIds: [],
  projectIds: [],
  mcpServerIds: [],
  excludedRuleIds,
  excludedRunbookIds: [],
  defaultWatch: 'task',
  boardScope: 'reach',
  boardGrants: [],
  boardAdmin: false,
  verifierLens: '',
});

// Bug: unticking a role-linked rule detaches it instead of excluding it (the role brings it straight back), or leaves it both attached and excluded, which the server refuses. Tier: High (reducer behind every agent save).
test.each<[string, GroupKind, AgentDraft, Pick<AgentDraft, 'ruleIds' | 'excludedRuleIds'>]>([
  ['via a role, untick: excluded', 'via', draft([], []), { ruleIds: [], excludedRuleIds: [5] }],
  [
    'via a role and by hand, untick: excluded and no longer by hand',
    'via',
    draft([5], []),
    { ruleIds: [], excludedRuleIds: [5] },
  ],
  [
    'via a role, excluded, tick: included again',
    'via',
    draft([], [5]),
    { ruleIds: [], excludedRuleIds: [] },
  ],
  ['by hand, untick: detached', 'hand', draft([5], []), { ruleIds: [], excludedRuleIds: [] }],
  [
    'available, tick: attached by hand',
    'available',
    draft([], []),
    { ruleIds: [5], excludedRuleIds: [] },
  ],
  [
    'available with a stored exclusion, tick: attached and the exclusion lifted',
    'available',
    draft([], [5]),
    { ruleIds: [5], excludedRuleIds: [] },
  ],
])('%s', (_case, group, before, after) => {
  const next = toggleItem(before, 'rule', 5, group);
  expect({ ruleIds: next.ruleIds, excludedRuleIds: next.excludedRuleIds }).toEqual(after);
});

const savedAgent = (changes: Partial<AgentDraft>): Agent =>
  ({ id: 1, userId: 1, ...draft([], []), ...changes }) as unknown as Agent;

// Bug: an open draft is a full snapshot and a save replaces every list, so a change made elsewhere (a bulk save) is written back over unless the draft is rebased. Tier: High (a save that silently reverts saved data).
test.each<[string, Partial<AgentDraft>, Partial<AgentDraft>, Partial<AgentDraft>, string[]]>([
  [
    'an untouched field takes the saved value',
    { name: 'mine' },
    { defaultModel: 'sonnet' },
    { name: 'mine', defaultModel: 'sonnet' },
    [],
  ],
  [
    'a list keeps the user’s change on top of the saved list',
    { tools: ['Read', 'Edit'] },
    { tools: ['Read', 'Bash'] },
    { tools: ['Read', 'Bash', 'Edit'] },
    [],
  ],
  [
    'a field edited in both places takes the saved value and says so',
    { defaultModel: 'haiku' },
    { defaultModel: 'sonnet' },
    { defaultModel: 'sonnet' },
    ['model'],
  ],
  [
    'an item the user excluded that the saved agent now attaches by hand stays attached',
    { excludedRuleIds: [5] },
    { ruleIds: [5] },
    { ruleIds: [5], excludedRuleIds: [] },
    ['rules'],
  ],
  [
    'a server the user ticked survives a server attached elsewhere',
    { mcpServerIds: [7] },
    { mcpServerIds: [8] },
    { mcpServerIds: [8, 7] },
    [],
  ],
  [
    'a grant the user ticked survives a grant added elsewhere',
    { boardGrants: ['needsReview'] },
    { boardGrants: ['backlog'] },
    { boardGrants: ['backlog', 'needsReview'] },
    [],
  ],
  [
    'board admin switched on here survives a watch changed elsewhere',
    { boardAdmin: true },
    { defaultWatch: 'plan' },
    { boardAdmin: true, defaultWatch: 'plan' },
    [],
  ],
  [
    'board admin switched on both here and elsewhere is not a dropped edit',
    { boardAdmin: true },
    { boardAdmin: true },
    { boardAdmin: true },
    [],
  ],
  [
    'read access changed here keeps the user’s value beside a watch changed elsewhere',
    { boardScope: 'all' },
    { defaultWatch: 'plan' },
    { boardScope: 'all', defaultWatch: 'plan' },
    [],
  ],
])('rebasing: %s', (_case, mine, elsewhere, expected, dropped) => {
  const base = draft([], []);
  const rebased = rebaseEdit(
    { base, draft: { ...base, ...mine }, dropped: [] },
    savedAgent({ ...base, ...elsewhere }),
  );
  expect(rebased.draft).toEqual({
    ...draftFromAgent(savedAgent({ ...base, ...elsewhere })),
    ...expected,
  });
  expect(rebased.dropped).toEqual(dropped);
});
