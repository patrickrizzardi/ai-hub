import { expect, test } from 'bun:test';

import type { ControlsSession } from '@shared/validation/AgentControls';

import { alsoHeldText, waitingText } from './dialogText';

const sessionFor = (agentId: number, over: Partial<ControlsSession>): ControlsSession => ({
  sessionId: `00000000-0000-4000-8000-${String(agentId).padStart(12, '0')}`,
  agentId,
  parentSessionId: null,
  state: 'idle',
  toolCall: null,
  runStartedAt: null,
  unreadMessages: 0,
  pendingReports: 0,
  hold: null,
  ...over,
});

const names: Record<number, string> = { 12: 'Lead Agent', 52: 'Fixer', 60: 'Researcher' };
const agentName = (agentId: number): string => names[agentId] ?? 'agent';
const agentLabel = (agentId: number): string => `${agentName(agentId)} #${agentId}`;

test('waitingText names how many agents the wait is on, or just "waiting"', () => {
  expect(waitingText(3)).toBe('waiting on 3 agents');
  expect(waitingText(1)).toBe('waiting on 1 agent');
  expect(waitingText(0)).toBe('waiting');
});

// Bug: the setter's name lowercased ("paused by lead agent #12") and an agent's hold not saying that
// Resume all leaves it.
test('alsoHeldText says what holds each agent, keeping the setter’s name as written', () => {
  const held = [
    sessionFor(12, { state: 'waiting' }),
    sessionFor(52, { hold: { owner: false, agentId: 12, agentHold: true, stopped: false } }),
    sessionFor(60, { hold: { owner: true, agentId: null, agentHold: false, stopped: true } }),
  ];
  expect(alsoHeldText(held, agentName, agentLabel, () => 3)).toBe(
    'Lead Agent #12 (waiting on 3 agents) · Fixer #52 stays paused by Lead Agent #12 and stays paused after Resume all · Researcher #60 (stopped by you)',
  );
});
