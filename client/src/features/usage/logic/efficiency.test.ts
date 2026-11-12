import type { EfficiencyAlarm, EfficiencyRow, UsageEfficiency } from '@shared/validation/UsageTabs';
import { expect, test } from 'bun:test';

import type { AgentInfo } from './agentInfos';
import { alarmsOf, efficiencyChips, efficiencyRows, wallSlices } from './efficiency';

const base = {
  runs: 1,
  tokens: 1,
  cacheHit: null,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  misses: 0,
  missTokens: 0,
  expected: {},
  requests: { total: 0, perRun: null },
  tokensPerRequest: null,
  turns: { total: 0, perRun: null },
  thinkingShare: null,
  secs: 0,
  apiSecs: 0,
  apiShare: null,
  offApiSecs: 0,
  toolSecs: 0,
  otherWaitSecs: 0,
  firstTokenMs: null,
  context: null,
  nudged: 0,
  webSearches: 0,
};

const row = (key: string, over: Partial<EfficiencyRow> = {}): EfficiencyRow => ({
  ...base,
  key,
  name: `agent-${key}`,
  ...over,
});

// Bug: the "where wall time went" bar is wider than the bar, a negative "other waiting" slice, or a
// range that ran nothing divides by zero. The API time of requests made side by side adds up and
// can pass the wall time (UsageTabs.ts, apiSecs). Tier: High (arithmetic).
test.each<[string, { secs: number; apiSecs: number; toolSecs: number }, Array<number>]>([
  ['nothing ran', { secs: 0, apiSecs: 0, toolSecs: 0 }, []],
  ['time left over', { secs: 100, apiSecs: 50, toolSecs: 30 }, [50, 30, 20]],
  ['api and tools take it all', { secs: 100, apiSecs: 70, toolSecs: 30 }, [70, 30, 0]],
  ['api time passes wall time', { secs: 100, apiSecs: 150, toolSecs: 50 }, [150, 50, 0]],
])('wallSlices: %s', (_what, time, secs) => {
  const slices = wallSlices(time);
  expect(slices.map((slice) => slice.secs)).toEqual(secs);
  const filled = slices.reduce((held, slice) => held + slice.share, 0);
  expect(slices.length === 0 || Math.abs(filled - 1) < 1e-9).toBe(true);
});

const alarm = (over: Partial<EfficiencyAlarm>): EfficiencyAlarm => ({
  at: '2026-11-13T10:00:00.000Z',
  agentId: 2,
  model: 'sonnet',
  tokens: 36_000,
  place: { sessionId: 's', task: null, round: null, chat: { sessionId: 'c', title: null } },
  ...over,
});

// Bug: a row lists another agent's or model's unexpected misses (an agent id matched as a prefix, a
// session with no agent matched to agent 0). Tier: High (what a figure is attributed to).
test('a row lists only its own agent’s or model’s unexpected misses', () => {
  const alarms = [
    alarm({ agentId: 2 }),
    alarm({ agentId: 22, model: 'opus' }),
    alarm({ agentId: null, model: 'sonnet' }),
  ];
  expect(alarmsOf('agent', row('2'), alarms)).toEqual([alarms[0]] as Array<EfficiencyAlarm>);
  expect(alarmsOf('model', row('sonnet'), alarms)).toEqual([
    alarms[0],
    alarms[2],
  ] as Array<EfficiencyAlarm>);
  expect(alarmsOf('agent', row('0'), alarms)).toEqual([]);
});

// Bug: the per-agent table drops the runs of sessions with no agent (its rows stop adding up to the
// tokens tile), shows an empty "No agent" row when there are none, or the row finds no unexpected
// misses because the agent filter matches an id. Tier: High (row shaping).
test('the runs of sessions with no agent are a row of their own, with their own misses', () => {
  const answer = (noAgent: Partial<typeof base> | null): UsageEfficiency =>
    ({
      rows: [row('1')],
      noAgent: noAgent === null ? null : { ...base, ...noAgent },
    }) as UsageEfficiency;
  expect(efficiencyRows(answer(null)).map((one) => one.key)).toEqual(['1']);
  expect(efficiencyRows(answer({ runs: 0 })).map((one) => one.key)).toEqual(['1']);
  const rows = efficiencyRows(answer({ runs: 3, tokens: 9 }));
  expect(rows.map((one) => [one.key, one.name, one.tokens])).toEqual([
    ['1', 'agent-1', 1],
    ['no-agent', 'No agent', 9],
  ]);
  const alarms = [alarm({ agentId: null }), alarm({ agentId: 1 })];
  expect(alarmsOf('agent', rows[1] as EfficiencyRow, alarms)).toEqual([
    alarms[0],
  ] as Array<EfficiencyAlarm>);
});

// Bug: the reviewer and model chips appear before the Agents lens says who reviews (so they would
// count nothing), Fable shows with no agent on it, or the per-model table gets agent chips. Tier:
// Medium (the chips are a filter the page offers).
test('the chips follow what is known of the agents', () => {
  const infos = new Map<string, AgentInfo>([
    ['1', { model: 'opus', effort: 'high', reviewer: false }],
    ['2', { model: 'sonnet', effort: 'medium', reviewer: true }],
  ]);
  const ids = (chips: ReturnType<typeof efficiencyChips>): Array<string> =>
    chips.map((chip) => chip.id);
  expect(ids(efficiencyChips('agent', null))).toEqual(['all', 'misses']);
  expect(ids(efficiencyChips('agent', infos))).toEqual([
    'all',
    'reviewers',
    'opus',
    'sonnet',
    'haiku',
    'misses',
  ]);
  expect(ids(efficiencyChips('model', infos))).toEqual(['all']);
});
