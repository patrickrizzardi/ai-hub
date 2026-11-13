import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { AgentUsageRow, TaskUsageRow } from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { agentCard, outsideCard, taskCard } from './cards';

const calibrated: TokensPerPercent = {
  state: 'calibrated',
  tokensPer1: 1_000_000,
  spread: 0,
  reports: 6,
  needed: 5,
};
const learning: TokensPerPercent = { ...calibrated, state: 'learning', tokensPer1: null };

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
// reviewer figures missing or in the wrong order, "learning" replaced by a made-up share, and a
// figure an agent lacks printed as a number.
test('an agent card: name and model first, then tokens, of week and time, then reviewer figures', () => {
  const card = agentCard(agent, calibrated);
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
  expect(agentCard({ ...agent, reviewer: null }, calibrated).reviewer).toBeNull();
});

test('while the estimate learns, a card says so instead of showing a share', () => {
  expect(agentCard(agent, learning).figures[1]).toEqual({ label: 'Of week', value: 'learning' });
  expect(
    outsideCard('Outside any chat', { runs: 1, tokens: 500, secs: 30, costMicros: 0 }, null)
      .figures[1]?.value,
  ).toBe('learning');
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
  const card = taskCard(row, calibrated);
  expect(card.chip?.label).toBe('Needs you');
  expect(card.agent).toBeNull();
  expect(card.reviewer).toBeNull();
});
