import { expect, test } from 'bun:test';

import { trendMetricOf, trendSplitOf } from './useUsageAddress';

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
