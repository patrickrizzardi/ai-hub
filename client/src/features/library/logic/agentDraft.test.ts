import { expect, test } from 'bun:test';

import type { AgentDraft, GroupKind } from './agentDraft';
import { toggleItem } from './agentDraft';

const draft = (ruleIds: Array<number>, excludedRuleIds: Array<number>): AgentDraft => ({
  name: 'executor',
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
