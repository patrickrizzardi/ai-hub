import { expect, test } from 'bun:test';

import type { SessionBulkRetireResult } from '../api/types';
import { sessionEntry } from '../testServer';
import { blockedReasonOf, noticeAfterRetire, selectionOf, undoIdsOf } from './bulkRetire';
import { rowOf } from './sessionList';

const names = { agent: 'planner', project: 'ai-hub', handedTo: null, dispatchedBy: null };
const rowFor = (id: string, over: Parameters<typeof sessionEntry>[1] = {}) =>
  rowOf(sessionEntry(id, { agentsRunning: 0, retired: false, ...over }), names);

const idle = rowFor('idle');
const lead = rowFor('lead', { agentsRunning: 1 });
const busyLead = rowFor('busy-lead', { agentsRunning: 3 });
const gone = rowFor('gone', { retired: true });

test('High: a session with agents running under it cannot be ticked, and the reason counts them', () => {
  expect(blockedReasonOf(idle)).toBeNull();
  expect(blockedReasonOf(lead)).toBe('Can’t retire while 1 agent under it runs');
  expect(blockedReasonOf(busyLead)).toBe('Can’t retire while 3 agents under it run');
  expect(blockedReasonOf(gone)).toBeNull();
});

test('High: a tick hidden by the filter still counts and is retired, and a tick that can no longer retire does not', () => {
  const other = rowFor('other');
  const selection = selectionOf(
    [idle, other, lead, gone],
    [idle, lead],
    new Set(['idle', 'other', 'lead', 'gone']),
  );
  expect(selection.tickedIds).toEqual(['idle', 'other']);
  expect(selection.notShown).toBe(1);
  expect(selection.eligibleShown.map((row) => row.session.id)).toEqual(['idle']);
  expect(selection.blockedShown).toBe(1);
  expect(selection.allShownTicked).toBe(true);
});

test('High: with nothing ticked, no shown row can retire and Select all is not "all"', () => {
  const selection = selectionOf([lead], [lead], new Set());
  expect(selection.eligibleShown).toEqual([]);
  expect(selection.allShownTicked).toBe(false);
});

const resultOf = (
  changed: ReadonlyArray<ReturnType<typeof sessionEntry>>,
  refused: SessionBulkRetireResult['refused'] = [],
): SessionBulkRetireResult => ({
  changed: changed.map(({ ownCostMicros: _own, subtreeCostMicros: _subtree, ...view }) => view),
  refused,
});

test('High: Undo sends the retired sessions and the observers that went with them, never the agents below them', () => {
  const changed = resultOf([
    sessionEntry('chosen'),
    sessionEntry('agent-below', { parentSessionId: 'chosen' }),
    sessionEntry('observer', { observes: 'chosen' }),
    sessionEntry('observer-of-agent', { observes: 'agent-below' }),
  ]).changed;
  expect(undoIdsOf(['chosen'], changed)).toEqual(['chosen', 'observer']);
});

test('High: the notice counts the sessions this press retired and keeps each refusal for the partial notice', () => {
  const whole = noticeAfterRetire(['a', 'b'], resultOf([sessionEntry('a'), sessionEntry('b')]));
  expect(whole).toEqual({ kind: 'retired', count: 2, undoIds: ['a', 'b'] });

  const refused = [{ sessionId: 'b', reason: 'a sub-agent started running' }];
  const partial = noticeAfterRetire(['a', 'b'], resultOf([sessionEntry('a')], refused));
  expect(partial).toEqual({ kind: 'partial', count: 1, refused, undoIds: ['a'] });

  const alreadyRetired = noticeAfterRetire(['a', 'b'], resultOf([sessionEntry('a')]));
  expect(alreadyRetired).toEqual({ kind: 'retired', count: 1, undoIds: ['a'] });
});
