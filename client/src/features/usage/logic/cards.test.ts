import type { AgentUsageRow, TaskUsageRow, WeekReport } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { agentCard, outsideCard, taskCard } from './cards';

// 1M tokens per 1%
const reported: WeekReport = {
  percent: 10,
  tokens: 10_000_000,
  resetsAt: '2026-11-12T00:00:00.000Z',
  measuredAt: '2026-11-11T00:00:00.000Z',
};

const agent: AgentUsageRow = {
  key: '2',
  name: 'code-reviewer',
  runs: 6,
  tokens: 2_310_000,
  secs: 185,
  costMicros: 1,
  model: 'sonnet',
  effort: 'high',
  share: 0.3,
  spark: [],
  tokensPerRun: 1,
  secsPerRun: 1,
  reviewer: { findings: 12, finished: 5, perRun: 2.4, foundAny: 0.8, rounds: null },
};

// Low tier (the phone's card model, presentation mapping): the card is the only place a phone shows an agent's figures,
// so a figure in the wrong slot or a reviewer line on a non-reviewer would mislead. Catches: the
// reviewer figures missing or in the wrong order, a dash replaced by a made-up share, and a
// figure an agent lacks printed as a number.
test('an agent card: name and model first, then tokens, of week and time, then reviewer figures', () => {
  const card = agentCard(agent, reported);
  expect(card.name).toBe('code-reviewer');
  expect(card.agent).toEqual(agent);
  expect(card.figures).toEqual([
    { label: 'Tokens', value: '2.31M' },
    { label: 'Of week', value: '≈ 2.3%' },
    { label: 'Time', value: '3m 5s' },
  ]);
  expect(card.reviewer).toEqual([
    { label: 'Findings', value: '12' },
    { label: 'Per run', value: '2.40' },
    { label: 'Found some', value: '80%' },
    { label: 'Rounds', value: '·' },
  ]);
  expect(agentCard({ ...agent, reviewer: null }, reported).reviewer).toBeNull();
});

test('with no week report, a card shows a dash instead of a share', () => {
  expect(agentCard(agent, null).figures[1]).toEqual({ label: 'Of week', value: '—' });
  expect(
    outsideCard('Outside any chat', { runs: 1, tokens: 500, secs: 30, costMicros: 0 }, null)
      .figures[1]?.value,
  ).toBe('—');
});

test('a task card carries its status chip and no model chip', () => {
  const row: TaskUsageRow = {
    key: '9',
    name: 'Plan page links',
    runs: 2,
    tokens: 5,
    secs: 1,
    costMicros: 0,
    plan: null,
    rounds: 3,
    findings: 4,
    worker: null,
    status: 'blocked',
    blockedBy: 'patrick',
  };
  const card = taskCard(row, reported);
  expect(card.chip?.label).toBe('Needs you');
  expect(card.agent).toBeNull();
  expect(card.reviewer).toBeNull();
});
