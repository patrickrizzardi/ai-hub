import { expect, test } from 'bun:test';

import type { HostCommandSummary } from '@shared/validation/HostCommand';

import { eventSentence } from './commandLog';

const event = (overrides: Partial<HostCommandSummary>): HostCommandSummary => ({
  id: 1,
  sessionId: null,
  agentId: 3,
  level: 'admin',
  serverId: null,
  grantId: null,
  probe: null,
  command: null,
  reason: null,
  detached: false,
  status: 'done',
  startedAt: '2026-11-13T14:00:00.000Z',
  finishedAt: null,
  exitCode: null,
  truncated: false,
  eventKind: 'requested',
  requestId: 5,
  accessHours: null,
  accessUntil: { kind: 'hours', hours: 4 },
  accessLevel: 'admin',
  accessAskedUntil: null,
  ...overrides,
});

// Bug: a request for a card or plan read "with no limit" in the log, since the sentence read accessHours (null for every kind but hours). Tier: Medium (state shown about a permission).
test('a request for a card or plan says that, never "with no limit"', () => {
  expect(eventSentence(event({ accessUntil: { kind: 'task', taskId: 12 } }), 'Ada').rest).toBe(
    ' for SSH admin access until card #12 is done',
  );
  expect(
    eventSentence(event({ eventKind: 'rejected', accessUntil: { kind: 'plan', planId: 7 } }), 'Ada')
      .rest,
  ).toBe(' Ada’s request for SSH admin access until plan #7 is done. No note.');
});

test('hours, no limit and the level read from accessUntil and accessLevel', () => {
  expect(eventSentence(event({ accessLevel: 'observe' }), 'Ada').rest).toBe(
    ' for SSH observe access for 4 hours',
  );
  expect(eventSentence(event({ accessUntil: { kind: 'none' } }), 'Ada').rest).toBe(
    ' for SSH admin access with no limit',
  );
  expect(eventSentence(event({ accessUntil: { kind: 'hours', hours: 1 } }), 'Ada').rest).toBe(
    ' for SSH admin access for 1 hour',
  );
});

test('an event with nothing kept does not claim no limit', () => {
  expect(eventSentence(event({ accessUntil: null, accessLevel: null }), 'Ada').rest).toBe(
    ' for SSH access for a time that was not kept',
  );
});

test('an approval the owner changed says what was granted and what was asked', () => {
  const changed = event({
    eventKind: 'approved',
    reason: 'for the deploy',
    accessUntil: { kind: 'hours', hours: 2 },
    accessAskedUntil: { kind: 'task', taskId: 12 },
  });
  expect(eventSentence(changed, 'Ada')).toEqual({
    lead: 'Approved',
    rest: ' SSH admin access for 2 hours for Ada (it asked for access until card #12 is done): “for the deploy”',
  });
  expect(eventSentence(event({ eventKind: 'approved', accessAskedUntil: null }), 'Ada').rest).toBe(
    ' SSH admin access for 4 hours for Ada',
  );
});
