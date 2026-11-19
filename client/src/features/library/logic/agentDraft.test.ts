import { expect, test } from 'bun:test';

import type { Agent } from '../api/types';
import type { AgentDraft, GroupKind } from './agentDraft';
import {
  draftFromAgent,
  isNewAgentDirty,
  newAgentDraft,
  parseMaxTurns,
  rebaseEdit,
  toggleItem,
} from './agentDraft';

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
  excludedRuleIds,
  excludedRunbookIds: [],
  defaultWatch: 'task',
  boardScope: 'reach',
  boardGrants: [],
  verifierLens: '',
  maxTurns: '',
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
    'a grant the user ticked survives a grant added elsewhere',
    { boardGrants: ['needsReview'] },
    { boardGrants: ['backlog'] },
    { boardGrants: ['backlog', 'needsReview'] },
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

// Bug: a Max turns text the server refuses is sent, or a blank one is sent as 0 instead of null (the hub default). Tier: High (parser of untrusted input).
test.each<[string, string, number | null | 'invalid']>([
  ['empty is the hub default', '', null],
  ['blank is the hub default', '   ', null],
  ['lowest', '1', 1],
  ['highest, padded', ' 200 ', 200],
  ['zero', '0', 'invalid'],
  ['over the range', '250', 'invalid'],
  ['decimal', '12.5', 'invalid'],
  ['exponent', '1e2', 'invalid'],
  ['negative', '-5', 'invalid'],
  ['words', 'ten', 'invalid'],
])('parseMaxTurns: %s', (_name, text, expected) => {
  const parsed = parseMaxTurns(text);
  expect(parsed.valid ? parsed.value : 'invalid').toBe(expected);
});

// Bug: Max turns on a new agent never counts as an edit, so the draft is dropped on switching away. Tier: High (draft state).
test('a typed Max turns makes a new agent draft dirty, and padding does not', () => {
  const blank = newAgentDraft();
  expect(isNewAgentDirty({ ...blank, maxTurns: '40' })).toBe(true);
  expect(isNewAgentDirty({ ...blank, maxTurns: '  ' })).toBe(false);
});
