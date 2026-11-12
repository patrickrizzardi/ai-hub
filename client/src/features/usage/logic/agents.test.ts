import type { AgentUsageRow, ReviewerFigures } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import type { SortState } from '@/lib/sort';

import type { AgentFilter } from './agents';
import { filterAgentRows, sortAgentRows } from './agents';

const row = (
  name: string,
  over: Partial<AgentUsageRow> = {},
  reviewer: Partial<ReviewerFigures> | null = null,
): AgentUsageRow => ({
  key: name,
  name,
  runs: 1,
  tokens: 1,
  secs: 1,
  costMicros: 1,
  model: 'sonnet',
  effort: 'medium',
  share: 0,
  spark: [],
  tokensPerRun: 1,
  secsPerRun: 1,
  reviewer:
    reviewer === null
      ? null
      : { findings: 0, finished: 1, perRun: 0, foundAny: 0, rounds: 1, ...reviewer },
  ...over,
});

const rows = [
  row('executor', { tokens: 980, runs: 3, model: 'opus' }),
  row('code-reviewer', { tokens: 1_900, runs: 12 }, { perRun: 2.6 }),
  row('a11y', { tokens: 70, runs: 5, model: 'haiku' }, { perRun: null }),
  row('Security', { tokens: 780, runs: 2, model: 'opus' }, { perRun: 0.1 }),
];

const names = (sorted: ReadonlyArray<AgentUsageRow>): Array<string> =>
  sorted.map((one) => one.name);

// Bug: numbers sort as text (980 above 1,900), a click on a reviewer column puts the agents that
// never reviewed (or reviewed with nothing finished) on top in one direction, or text sorts by
// case. Tier: Medium (the table's sort, a feature of the Agents lens).
test.each<[SortState, Array<string>]>([
  [{ key: 'tokens', direction: 'desc' }, ['code-reviewer', 'executor', 'Security', 'a11y']],
  [{ key: 'ofWeek', direction: 'asc' }, ['a11y', 'Security', 'executor', 'code-reviewer']],
  [{ key: 'runs', direction: 'asc' }, ['Security', 'executor', 'a11y', 'code-reviewer']],
  [{ key: 'perRun', direction: 'desc' }, ['code-reviewer', 'Security', 'executor', 'a11y']],
  [{ key: 'perRun', direction: 'asc' }, ['Security', 'code-reviewer', 'executor', 'a11y']],
  [{ key: 'name', direction: 'asc' }, ['a11y', 'code-reviewer', 'executor', 'Security']],
])('sorting by %p', (sort, order) => {
  expect(names(sortAgentRows(rows, sort))).toEqual(order);
});

// Bug: the reviewers chip keeps an agent that never reviewed, a model chip keeps another model, or
// the search is case sensitive. Tier: Medium (the table's filter, a feature of the Agents lens).
test.each<[AgentFilter, string, Array<string>]>([
  ['all', '', ['executor', 'code-reviewer', 'a11y', 'Security']],
  ['reviewers', '', ['code-reviewer', 'a11y', 'Security']],
  ['opus', '', ['executor', 'Security']],
  ['all', 'SEC', ['Security']],
  ['haiku', 'exec', []],
])('filter %s with search %p', (filter, query, kept) => {
  expect(names(filterAgentRows(rows, filter, query))).toEqual(kept);
});
