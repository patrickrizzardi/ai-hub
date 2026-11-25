import { expect, test } from 'bun:test';

import type { SessionHold } from '@shared/validation/AgentControls';

import { holdLockLine, holdRowLine, holdTitle, setterOf } from './holds';

const label = (agentId: number): string => `Planner #${agentId}`;
const own: SessionHold = { owner: true, agentId: null, agentHold: false, stopped: false };
const byAgent: SessionHold = { owner: false, agentId: 31, agentHold: true, stopped: false };

// Bug: a hold reading as the owner's when an agent set it, so the owner is told "its lead can't
// resume it" while the lead can.
test('setterOf reads "you" for the owner, the agent from its own record, else "an agent"', () => {
  expect(setterOf(own, label)).toBe('you');
  expect(setterOf(byAgent, label)).toBe('Planner #31');
  expect(setterOf({ ...byAgent, agentId: null }, label)).toBe('an agent');
});

test('holdTitle and holdRowLine tell Paused from Stopped and who can release', () => {
  expect(holdTitle(own, label)).toBe('Paused by you');
  expect(holdTitle({ ...own, stopped: true }, label)).toBe('Stopped by you');
  expect(holdRowLine(own, label)).toBe('Paused by you · its lead can’t resume it');
  expect(holdRowLine(byAgent, label)).toBe('Paused by Planner #31 · stays paused after Resume all');
});

test('holdLockLine locks only a hold the owner set', () => {
  const lead = ['Planner #31', 'Lead Agent #12'];
  expect(holdLockLine(own, lead)).toEqual({
    locked: true,
    text: 'Only you can resume it. Its lead, Planner #31, can’t: its messages and dispatches wait here in order.',
  });
  expect(holdLockLine({ ...own, stopped: true }, lead).text).toContain(
    'told it was stopped mid-step',
  );
  expect(holdLockLine(own, []).text).toBe('Only you can resume it.');
  expect(holdLockLine(byAgent, lead)).toEqual({
    locked: false,
    text: 'You or its leads (Planner #31, Lead Agent #12) can resume it. Resume all leaves it paused.',
  });
});
