import { expect, test } from 'bun:test';

import type { ControlsSession } from '@shared/validation/AgentControls';

import {
  alsoHeldOf,
  killChips,
  killTotals,
  letFinishIds,
  runningForMs,
  stopCounts,
  stopPrimaryLabel,
  stopPrimaryShort,
  trackRows,
  waitingOnCount,
} from './dialogModel';

const sessionFor = (id: number, over: Partial<ControlsSession> = {}): ControlsSession => ({
  sessionId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  agentId: id,
  parentSessionId: null,
  state: 'running',
  toolCall: null,
  runStartedAt: null,
  unreadMessages: 0,
  pendingReports: 0,
  hold: null,
  ...over,
});

const bashCall = {
  id: 'a',
  name: 'Bash',
  label: 'bun run test',
  startedAt: '2026-11-24T14:00:00.000Z',
};
const backend = sessionFor(44, { toolCall: bashCall, unreadMessages: 4, pendingReports: 1 });
const planner = sessionFor(31, {
  toolCall: { id: 'r', name: 'Read', label: 'a.tsx', startedAt: '2026-11-24T14:00:00.000Z' },
  unreadMessages: 3,
});
const designer = sessionFor(48);

const rowsOf = (...sessions: Array<ControlsSession>) => trackRows([], sessions);

test('High: trackRows keeps a finished row, dimmed, and adds an agent that starts later (bug: a finished agent vanishing from the open Stop dialog (the list jumping under the cursor), or an agent that starts while it is open being missed)', () => {
  const first = rowsOf(backend, planner);
  const afterFinish = trackRows(first, [
    { ...planner, state: 'idle', toolCall: null },
    backend,
    designer,
  ]);
  expect(afterFinish.map((row) => [row.session.agentId, row.finished])).toEqual([
    [44, false],
    [31, true],
    [48, false],
  ]);
  // the dimmed row keeps what it showed while it ran
  expect(afterFinish[1]?.session.toolCall?.name).toBe('Read');
});

test('trackRows marks a row finished when its agent leaves the preview, and does not list idle newcomers', () => {
  const first = rowsOf(backend);
  const next = trackRows(first, [sessionFor(52, { state: 'idle' })]);
  expect(next.map((row) => [row.session.agentId, row.finished])).toEqual([[44, true]]);
});

test('alsoHeldOf lists idle sessions that have no row', () => {
  const held = sessionFor(52, { state: 'idle' });
  expect(alsoHeldOf([backend, held], rowsOf(backend)).map((session) => session.agentId)).toEqual([
    52,
  ]);
});

test('High: letFinishIds sends only ticked rows with an open call that have not finished (bug: "Let this finish" sent for an agent with no tool call or an ended turn: the server would wait on nothing)', () => {
  const rows = trackRows(rowsOf(backend, planner, designer), [
    backend,
    { ...planner, state: 'idle', toolCall: null },
    designer,
  ]);
  const ticked = new Set([backend, planner, designer].map((session) => session.sessionId));
  expect(letFinishIds(rows, ticked)).toEqual([backend.sessionId]);
});

test('stopCounts splits agents into stopped now and let through', () => {
  const rows = rowsOf(backend, planner, designer);
  expect(stopCounts(rows, new Set())).toEqual({ now: 3, after: 0 });
  expect(stopCounts(rows, new Set([backend.sessionId]))).toEqual({ now: 2, after: 1 });
});

test('stopPrimaryLabel and its phone form name the counts, and "Hold all now" once all finished', () => {
  const rows = rowsOf(backend, planner, designer);
  const ticked = new Set([backend.sessionId]);
  expect(stopPrimaryLabel(rows, new Set())).toBe('Stop 3 now');
  expect(stopPrimaryLabel(rows, ticked)).toBe('Stop 2 now, 1 after');
  expect(stopPrimaryShort(rows, ticked)).toBe('Stop 2, 1 after');
  const finished = trackRows(rows, []);
  expect(stopPrimaryLabel(finished, new Set())).toBe('Hold all now');
  expect(stopPrimaryShort(finished, new Set())).toBe('Hold all now');
});

test('killTotals sums what Kill would drop, counting idle agents only for their unread messages', () => {
  const idleWithMail = sessionFor(52, { state: 'idle', unreadMessages: 2 });
  expect(killTotals([backend, planner, idleWithMail], new Set([backend.sessionId]))).toEqual({
    agents: 3,
    runningSteps: 2,
    unreadMessages: 9,
    reports: 1,
    after: 1,
  });
});

test('High: killChips: Bash adds two chips, a row let through drops its step chips, unread always shows (bug: telling Chief a let-through call loses its output, when Kill keeps it ("its output is kept"))', () => {
  expect(killChips(backend, false).map((chip) => chip.text)).toEqual([
    'Bash killed',
    'partial output',
    '4 unread',
  ]);
  expect(killChips(backend, true).map((chip) => chip.text)).toEqual(['4 unread']);
  expect(killChips(planner, false).map((chip) => chip.text)).toEqual([
    'the result so far',
    '3 unread',
  ]);
  const heldIdle = sessionFor(52, {
    state: 'idle',
    unreadMessages: 1,
    hold: { owner: false, agentId: 12, agentHold: true, stopped: false },
  });
  expect(killChips(heldIdle, false).map((chip) => chip.text)).toEqual(['1 waiting message']);
});

test('runningForMs reads the call clock on the server time and never goes negative', () => {
  const startedAt = '2026-11-24T14:00:00.000Z';
  const serverNow = Date.parse('2026-11-24T14:01:42.000Z');
  const skew = 5_000;
  expect(runningForMs(startedAt, serverNow + skew, skew)).toBe(102_000);
  expect(runningForMs(startedAt, Date.parse(startedAt) - 9_000, 0)).toBe(0);
});

const waiting = sessionFor(12, {
  state: 'waiting',
  toolCall: {
    id: 'w',
    name: 'mcp__hub__wait_for_agents',
    label: '',
    startedAt: '2026-11-24T14:00:00.000Z',
  },
  unreadMessages: 2,
});

test('High: a waiting agent is not a Stop row: it is "also held", with nothing to let finish (bug: an agent blocked in wait_for_agents listed as a Stop row with a "Let this finish" box and an "its wait" loss, and counted as a running step Kill drops. It has nothing running)', () => {
  const rows = rowsOf(backend, waiting);
  expect(rows.map((row) => row.session.agentId)).toEqual([44]);
  expect(alsoHeldOf([backend, waiting], rows).map((session) => session.agentId)).toEqual([12]);
  const kept = trackRows(rows, [backend, waiting]);
  expect(kept.map((row) => row.session.agentId)).toEqual([44]);
});

test('Kill lists a waiting agent for its unread messages only: no step, no running count, no let-through', () => {
  expect(killChips(waiting, false).map((chip) => chip.text)).toEqual(['2 unread']);
  const totals = killTotals([backend, waiting], new Set([waiting.sessionId, backend.sessionId]));
  expect(totals.runningSteps).toBe(1);
  expect(totals.after).toBe(1);
  const killRows = [backend, waiting].map((session) => ({ session, finished: false }));
  expect(letFinishIds(killRows, new Set([waiting.sessionId]))).toEqual([]);
});

test('waitingOnCount counts the agents a waiting session dispatched that still work', () => {
  const child = (id: number, state: ControlsSession['state']): ControlsSession =>
    sessionFor(id, { state, parentSessionId: waiting.sessionId });
  expect(
    waitingOnCount(
      [waiting, child(60, 'running'), child(61, 'running'), child(62, 'idle')],
      waiting,
    ),
  ).toBe(2);
  expect(waitingOnCount([waiting], waiting)).toBe(0);
});
