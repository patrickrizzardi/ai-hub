import { expect, test } from 'bun:test';

import type { Agent, Role, Rule, Runbook } from '../api/types';
import { filterRunbooks, matchesSearch, roleUsage } from './libraryLists';

const agent = (extra: Partial<Agent>): Agent =>
  ({
    id: 1,
    roleIds: [],
    ruleIds: [],
    runbookIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    ...extra,
  }) as Agent;
const runbook = (id: number, agentCount: number): Runbook =>
  ({ id, name: `runbook ${id}`, description: '', roleIds: [], agentCount }) as unknown as Runbook;

// Bug: the Unused chip or the search drops a runbook it should keep. Tier: High (filter helper).
test('the Unused chip keeps only what no agent gets, and search ignores case', () => {
  const runbooks = [runbook(5, 2), runbook(6, 0)];
  expect(filterRunbooks(runbooks, '', 'unused').map((row) => row.id)).toEqual([6]);
  expect(filterRunbooks(runbooks, 'RUNBOOK 5', 'all').map((row) => row.id)).toEqual([5]);
  expect(matchesSearch('  ', 'anything')).toBe(true);
});

// Bug: the role picker says a role is unused while rules carry it, or miscounts. Tier: High (formatter).
test('where a role is used reads as counts, or "on nothing yet"', () => {
  const role = { id: 9, name: 'engineering' } as Role;
  const rules = [{ roleIds: [9] }, { roleIds: [9] }] as Array<Rule>;
  expect(roleUsage(role, [agent({ roleIds: [9] })], rules, [])).toBe('1 agent · 2 rules');
  expect(roleUsage(role, [], rules, [])).toBe('no agents · 2 rules');
  expect(roleUsage(role, [], [], [])).toBe('on nothing yet');
});
