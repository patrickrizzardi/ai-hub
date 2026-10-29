import { expect, test } from 'bun:test';

import type { Agent, Role, Rule, Runbook } from '../api/types';
import { agentGets, filterRunbooks, matchesSearch, roleUsage } from './libraryLists';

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
const runbook = (id: number, roleIds: Array<number>): Runbook =>
  ({ id, name: `runbook ${id}`, description: '', roleIds }) as unknown as Runbook;

// Bug: the sidebar counts an agent that excludes an item, or misses one that gets it by hand, so "Unused" hides runbooks in use. Tier: High (the role-membership rule the sidebar reads).
test.each<[string, Partial<Agent>, boolean]>([
  ['by hand', { runbookIds: [5] }, true],
  ['through a shared role', { roleIds: [9] }, true],
  ['through a role it excludes', { roleIds: [9], excludedRunbookIds: [5] }, false],
  [
    'by hand although excluded through a role (cannot both be stored, hand wins)',
    { runbookIds: [5], excludedRunbookIds: [5] },
    true,
  ],
  ['no link at all', { roleIds: [8] }, false],
])('an agent gets a runbook %s: %p', (_case, links, gets) => {
  expect(agentGets(agent(links), 'runbook', runbook(5, [9]))).toBe(gets);
});

// Bug: the Unused chip or the search drops a runbook it should keep. Tier: High (filter helper).
test('the Unused chip keeps only what no agent gets, and search ignores case', () => {
  const runbooks = [runbook(5, [9]), runbook(6, [])];
  const agents = [agent({ roleIds: [9] })];
  expect(filterRunbooks(runbooks, agents, '', 'unused').map((row) => row.id)).toEqual([6]);
  expect(filterRunbooks(runbooks, agents, 'RUNBOOK 5', 'all').map((row) => row.id)).toEqual([5]);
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
