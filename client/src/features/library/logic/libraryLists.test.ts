import { expect, test } from 'bun:test';

import type { Agent, Role, Rule, Runbook } from '../api/types';
import { filterAgents, filterRunbooks, matchesId, matchesSearch, roleUsage } from './libraryLists';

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

// Bug: the Live chip lists an idle agent or hides a live one, or an agent cannot be found by its description. Tier: High (filter helper).
test('the Live chip keeps only agents with a running session, and search reads the description', () => {
  const agents = [
    agent({ id: 1, name: 'executor', definition: '', description: 'Runs one phase', live: true }),
    agent({
      id: 2,
      name: 'recon',
      definition: '',
      description: null,
      live: false,
      defaultModel: 'sonnet',
    }),
  ];
  expect(filterAgents(agents, '', 'live').map((row) => row.id)).toEqual([1]);
  expect(filterAgents(agents, 'one phase', 'all').map((row) => row.id)).toEqual([1]);
  expect(filterAgents(agents, '', 'sonnet').map((row) => row.id)).toEqual([2]);
});

// Bug: the role picker says a role is unused while rules carry it, or miscounts. Tier: High (formatter).
test('where a role is used reads as counts, or "on nothing yet"', () => {
  const role = { id: 9, name: 'engineering' } as Role;
  const rules = [{ roleIds: [9] }, { roleIds: [9] }] as Array<Rule>;
  expect(roleUsage(role, [agent({ roleIds: [9] })], rules, [])).toBe('1 agent · 2 rules');
  expect(roleUsage(role, [], rules, [])).toBe('no agents · 2 rules');
  expect(roleUsage(role, [], [], [])).toBe('on nothing yet');
});

const sessionId = 'a27e4cd6-6e34-4bee-b439-d69a4a75b695';

// Bug: Chief types the "rule #12" an agent quoted and the list shows nothing, or "#1" lists rule 12. Tier: High (matcher).
test.each([
  ['12', 12, true],
  ['#12', 12, true],
  [' #12 ', 12, true],
  ['1', 12, false],
  ['123', 12, false],
  ['#', 12, false],
  [sessionId, sessionId, true],
  ['A27E4CD6', sessionId, true],
  ['a27e4cd6-6e34', sessionId, true],
  ['6e34', sessionId, false],
  [`/artifacts/${sessionId}`, sessionId, true],
  [`http://hub/sessions?id=${sessionId.slice(0, 8)}`, sessionId, true],
  [`/artifacts/${sessionId}`, 'ddf39cf1-6d08-4728-b8d7-2799fc322a8c', false],
] as const)('matchesId(%p, %p) is %p', (query, id, expected) => {
  expect(matchesId(query, id)).toBe(expected);
});

// Bug: a rule found by its id also needs its name searchable, and an id must not match as text ("1" inside "#12"). Tier: High (matcher).
test('a search matches the id or the text, and a number only as a whole id', () => {
  expect(matchesSearch('#12', { id: 12 }, 'running-checks')).toBe(true);
  expect(matchesSearch('running', { id: 12 }, 'running-checks')).toBe(true);
  expect(matchesSearch('1', { id: 12 }, 'running-checks')).toBe(false);
  expect(matchesSearch('1', { id: 12 }, 'rule 1 of 3')).toBe(true);
  expect(matchesSearch('a27e', { id: sessionId }, 'Fix inbox')).toBe(true);
});
