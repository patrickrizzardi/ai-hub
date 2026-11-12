import { expect, test } from 'bun:test';

import { agentOf, trendMetricOf, trendSplitOf } from './useUsageAddress';

// Bug: a reload, a link or a typo in ?metric= or ?split= lands on a blank Trends tab, or reads a
// word it should not (a case-folded one). Tier: High (parsing the address).
test.each<[string | null, string]>([
  [null, 'tokens'],
  ['', 'tokens'],
  ['time', 'time'],
  ['runs', 'runs'],
  ['findings', 'findings'],
  ['Tokens', 'tokens'],
  ['cost', 'tokens'],
])('trendMetricOf(%p) is %s', (word, metric) => {
  expect(trendMetricOf(word)).toBe(metric as ReturnType<typeof trendMetricOf>);
});

test.each<[string | null, string]>([
  [null, 'agent'],
  ['model', 'model'],
  ['agent', 'agent'],
  ['Model', 'agent'],
  ['project', 'agent'],
])('trendSplitOf(%p) is %s', (word, split) => {
  expect(trendSplitOf(word)).toBe(split as ReturnType<typeof trendSplitOf>);
});

// Bug: ?agent=1e1, 0x10 or " 7" read as an agent (Number() accepts them), so a mangled link opens
// another agent's detail. Tier: High (parsing the address).
test.each<[string | null, number | null]>([
  [null, null],
  ['7', 7],
  ['0', null],
  ['-3', null],
  ['1e1', null],
  ['0x10', null],
  [' 7', null],
  ['7.5', null],
])('agentOf(%p) is %p', (word, id) => {
  expect(agentOf(word)).toBe(id);
});
