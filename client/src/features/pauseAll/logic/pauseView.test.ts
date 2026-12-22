import { expect, test } from 'bun:test';

import type { PauseAllState } from '@shared/validation/PauseAll';

import { agentHoldSetters, barCountsOf, pauseCountsOf, rowPauseOf } from './pauseView';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const third = '33333333-3333-4333-8333-333333333333';
const fourth = '44444444-4444-4444-8444-444444444444';

const paused: PauseAllState = {
  allPaused: true,
  kind: 'stop',
  pausedAt: '2026-11-24T14:02:00.000Z',
  toStop: 3,
  running: 1,
  held: 2,
  runningIds: [],
  runningByProject: [],
  runningLeadIds: [],
  pausedOwn: 1,
  ownPaused: [{ sessionId: fourth, waiting: 1, owner: true, stopped: false }],
  sessions: [
    { sessionId: first, stopping: false, waiting: 2, cut: true },
    { sessionId: second, stopping: false, waiting: 0, cut: false },
    { sessionId: third, stopping: true, waiting: 0, cut: true },
  ],
};

// Bug: the bar and the pane header counting a session that is still stopping as held, or promising to
// start an agent with nothing waiting on Resume all. Tier: Low (display counts), named by the card.
test('counts stopping, held and starting agents from the session list', () => {
  expect(pauseCountsOf(paused)).toEqual({ stopping: 1, held: 2, starting: 1 });
  expect(pauseCountsOf(undefined)).toEqual({ stopping: 0, held: 0, starting: 0 });
});

// Bug: a row reading "step stopped at" for a session whose step was never cut, or a held row left
// behind after Resume all.
test('reads a row from the list: stopped time only when its step was cut, nothing once resumed', () => {
  expect(rowPauseOf(paused, first)).toEqual({
    own: false,
    stopping: false,
    waiting: 2,
    stoppedAt: paused.pausedAt,
  });
  expect(rowPauseOf(paused, second)?.stoppedAt).toBeNull();
  expect(rowPauseOf({ ...paused, allPaused: false, sessions: [] }, first)).toBeNull();
});

// Bug: the row of a session the owner paused on its own reading as held by Pause all (so it looks
// like Resume all will start it), or losing its own Resume once Pause all ends.
test('reads a session paused on its own as its own, with or without Pause all', () => {
  const own = { own: true, stopping: false, waiting: 1, stoppedAt: null };
  expect(rowPauseOf(paused, fourth)).toEqual(own);
  expect(rowPauseOf({ ...paused, allPaused: false, sessions: [] }, fourth)).toEqual(own);
});

// Bug: the bar counting a stopped hold as paused, or a hold an agent set as a hold of the owner.
test('barCountsOf splits paused from stopped and counts waiting messages', () => {
  const state: PauseAllState = {
    ...paused,
    allPaused: false,
    kind: null,
    runningIds: [first],
    runningByProject: [],
    runningLeadIds: [first],
    pausedOwn: 3,
    held: 6,
    ownPaused: [
      { sessionId: first, waiting: 1, owner: false, stopped: false },
      { sessionId: second, waiting: 1, owner: true, stopped: false },
      { sessionId: third, waiting: 4, owner: true, stopped: true },
    ],
  };
  expect(barCountsOf(state)).toEqual({
    running: 1,
    leads: 1,
    agents: 0,
    paused: 2,
    stopped: 1,
    waiting: 6,
  });
  expect(barCountsOf(undefined)).toEqual({
    running: 0,
    leads: 0,
    agents: 0,
    paused: 0,
    stopped: 0,
    waiting: 0,
  });
});

// Bug class: leads and agents counted apart from the total, so the three could disagree on the bar.
test('barCountsOf: leads plus agents is always the running total, a lead that stopped running drops out', () => {
  const state: PauseAllState = {
    ...paused,
    running: 3,
    runningIds: [first, second, third],
    runningLeadIds: [first, fourth],
  };
  const counts = barCountsOf(state);
  expect(counts).toMatchObject({ running: 3, leads: 1, agents: 2 });
  expect(counts.leads + counts.agents).toBe(counts.running);
});

test('agentHoldSetters names each agent that set a hold once, "an agent" when unrecorded', () => {
  const state: PauseAllState = {
    ...paused,
    ownPaused: [
      { sessionId: first, waiting: 1, owner: false, stopped: false },
      { sessionId: second, waiting: 1, owner: false, stopped: false },
      { sessionId: third, waiting: 1, owner: false, stopped: false },
      { sessionId: fourth, waiting: 1, owner: true, stopped: false },
    ],
  };
  const holdOf = (sessionId: string) =>
    sessionId === third ? null : { owner: false, agentId: 12, agentHold: true, stopped: false };
  expect(agentHoldSetters(state, holdOf, (agentId) => `Lead Agent #${agentId}`)).toEqual([
    'Lead Agent #12',
    'an agent',
  ]);
});
