import type {
  ReliabilityFigures,
  ReliabilityRow,
  ReliabilityRun,
  ReliabilityTerminal,
  UsageReliability,
} from '@shared/validation/UsageTabs';
import { expect, test } from 'bun:test';

import { NO_AGENT_KEY } from './agentInfos';
import {
  mainErrorKind,
  reliabilityColumns,
  reliabilityRows,
  runsOfAgent,
  runsOfKind,
  terminalKey,
  terminalName,
} from './reliability';
import { visibleColumns } from './tableColumns';

const figures = (over: Partial<ReliabilityFigures> = {}): ReliabilityFigures => ({
  runs: 5,
  finished: 5,
  failed: 0,
  stalled: 0,
  stopped: 0,
  interrupted: 0,
  running: 0,
  errorRate: 0,
  stopRate: 0,
  runSecs: null,
  errorKind: null,
  otherKinds: 0,
  ...over,
});

const data = (noAgent: ReliabilityFigures): UsageReliability =>
  ({ rows: [{ key: '1', name: 'executor', ...figures() }], noAgent }) as UsageReliability;

const run = (over: Partial<ReliabilityRun>): ReliabilityRun =>
  ({
    agentId: 1,
    outcome: 'failed',
    errorKind: null,
    ...over,
  }) as ReliabilityRun;

test('High: the runs of sessions with no agent are a row of their own only when there are some (bug: runs of sessions with no agent leave the per-agent table, so its rows stop adding up to the tiles; or an empty "No agent" row of 0 runs clutters every account)', () => {
  expect(reliabilityRows(data(figures({ runs: 0, finished: 0 }))).map((row) => row.key)).toEqual([
    '1',
  ]);
  const rows = reliabilityRows(data(figures({ runs: 3, failed: 3, finished: 0 })));
  expect(rows.map((row) => row.key)).toEqual(['1', NO_AGENT_KEY]);
  expect(rows.at(-1)?.name).toBe('No agent');
});

test("High: a panel lists the runs of its own agent or error kind and no others (bug: an agent's panel lists another agent's runs (or the runs of no agent, whose id is null), or an error kind's panel lists a stopped run, or the unclassified failures go under a kind)", () => {
  const stalled = run({ agentId: 1, errorKind: 'stall', outcome: 'stalled' });
  const other = run({ agentId: 2, errorKind: 'stall' });
  const noAgent = run({ agentId: null, errorKind: null });
  const stopped = run({ agentId: 1, outcome: 'stopped' });
  const runs = [stalled, other, noAgent, stopped];
  expect(runsOfAgent(runs, '1')).toEqual([stalled, stopped]);
  expect(runsOfAgent(runs, NO_AGENT_KEY)).toEqual([noAgent]);
  expect(runsOfKind(runs, 'stall')).toEqual([stalled, other]);
  expect(runsOfKind(runs, null)).toEqual([noAgent]);
});

test.each<[Pick<ReliabilityTerminal, 'reason' | 'hasResult'>, string, string]>([
  [{ reason: 'completed', hasResult: true }, 'completed', 'completed'],
  [{ reason: null, hasResult: false }, 'no-result', 'No result'],
  [{ reason: null, hasResult: true }, 'unnamed', 'No reason named'],
])(
  'High: terminal reason %p has key %s and name %s (bug: a terminal reason of null reads as one row for a run with no result and a result that named no reason alike, or one of them has no key and the two rows collide)',
  (reason, key, name) => {
    const row = { ...reason, meaning: null, runs: 1, share: 1, agents: 1 };
    expect(terminalKey(row)).toBe(key);
    expect(terminalName(row)).toBe(name);
  },
);

test.each<[ReliabilityRow['errorKind'], number, string | null]>([
  [null, 0, null],
  ['stall', 0, 'stall'],
  ['stall', 2, 'stall +2'],
])('main error kind %p with %i others reads %p', (kind, others, shown) => {
  expect(
    mainErrorKind({ key: '1', name: 'a', ...figures({ errorKind: kind, otherKinds: others }) }),
  ).toBe(shown);
});

test("High: the per-agent table starts with the outcomes, the rates, the run times and the main error kind (bug: the per-agent table's first view shows a column the mockup keeps off (Running), or hides the run times it leads with)", () => {
  expect(visibleColumns(reliabilityColumns, {}).map((column) => column.key)).toEqual([
    'name',
    'runs',
    'finished',
    'failed',
    'stalled',
    'stopped',
    'interrupted',
    'errorRate',
    'stopRate',
    'time_avg',
    'time_median',
    'time_p95',
    'kind',
  ]);
});
