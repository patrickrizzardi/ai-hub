import { expect, test } from 'bun:test';

import { capacityOf, meterSharesOf, totalCopyOf } from './runningCopy';

test('capacityOf: nothing, normal, full and over, with how many are over', () => {
  expect(capacityOf(0, 20)).toEqual({ state: 'nothing', limit: 20, over: 0 });
  expect(capacityOf(14, 20)).toEqual({ state: 'normal', limit: 20, over: 0 });
  expect(capacityOf(20, 20)).toEqual({ state: 'full', limit: 20, over: 0 });
  expect(capacityOf(21, 20)).toEqual({ state: 'over', limit: 20, over: 1 });
  expect(capacityOf(22, 20)).toEqual({ state: 'over', limit: 20, over: 2 });
});

test('the total tooltip says what the approved Notes frame says, word for word', () => {
  expect(totalCopyOf(14, capacityOf(14, 20))).toEqual({
    lead: '14 agents are working right now.',
    rest: "Your limit is 20 at once (Settings › Capacity). Paused agents don't count. It can briefly go over the limit: a lead always wakes to answer its own agents, so they never get stuck waiting on each other.",
  });
  expect(totalCopyOf(20, capacityOf(20, 20))).toEqual({
    lead: 'Full: 20 working, the most allowed at once.',
    rest: "A new agent can't start until one finishes. A lead can still wake to answer its own agents, so this may briefly read 21 of 20.",
  });
  expect(totalCopyOf(21, capacityOf(21, 20))).toEqual({
    lead: '21 working: 1 over your limit of 20.',
    rest: "That's on purpose and short-lived. A lead woke up to answer a question from one of its own agents. If it had to wait for a free place, the lead and its agents would wait on each other forever. The count drops back once the lead has answered.",
  });
  expect(totalCopyOf(22, capacityOf(22, 20)).rest).toContain(
    'Leads woke up to answer questions from their own agents.',
  );
  expect(totalCopyOf(0, capacityOf(0, 20))).toEqual({
    lead: 'No agent is working right now.',
    rest: 'Up to 20 can work at once (Settings › Capacity).',
  });
});

test('the meter fills as shares of the limit, and of the total once it is past the limit', () => {
  expect(meterSharesOf({ running: 14, leads: 4, agents: 10 }, 20)).toEqual({
    leads: 0.2,
    agents: 0.5,
  });
  const over = meterSharesOf({ running: 21, leads: 5, agents: 16 }, 20);
  expect(over.leads + over.agents).toBeCloseTo(1);
});
