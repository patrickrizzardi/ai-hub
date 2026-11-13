import { expect, test } from 'bun:test';

import { sortedBy } from '../../library/logic/libraryLists';
import type { SessionView } from '../api/types';
import { defaultSessionSort, rowOf, sessionColumns } from './sessionList';

const stamp = (minute: number): string =>
  `2026-11-01T12:${String(minute).padStart(2, '0')}:00.000Z`;

const session = (id: string, over: Partial<SessionView>): SessionView => ({
  id,
  agentId: 1,
  projectId: 1,
  title: id,
  parentSessionId: null,
  contextTokens: null,
  contextWindow: null,
  mode: 'work',
  createdAt: stamp(0),
  updatedAt: stamp(0),
  state: 'idle',
  lastOutcome: 'finished',
  lastRunAt: stamp(0),
  runCount: 1,
  asking: false,
  askingOwner: false,
  pause: 'none',
  handedTo: null,
  verifiesTaskId: null,
  noProject: false,
  retired: false,
  pinnedAccountId: null,
  accountId: 1,
  accountName: 'Claude',
  accountSource: 'default',
  ...over,
});

const order = (sessions: ReadonlyArray<SessionView>, direction: 'asc' | 'desc'): Array<string> =>
  sortedBy(
    sessions.map((one) =>
      rowOf(one, { agent: 'agent', project: 'project', handedTo: null, dispatchedBy: null }),
    ),
    sessionColumns,
    { key: 'running', direction },
  ).map((row) => row.session.id);

// a dispatched session that asks reads "waiting on agent": its run is open, so it ranks as running
const mixed = [
  session('idle-old', { lastRunAt: stamp(1) }),
  session('failed-old', { lastOutcome: 'failed', lastRunAt: stamp(2) }),
  session('running-old', { state: 'running', lastRunAt: stamp(3) }),
  session('idle-new', { lastRunAt: stamp(10) }),
  session('asking-dispatched', {
    asking: true,
    parentSessionId: 'x',
    lastRunAt: stamp(4),
  }),
  session('asking-yours', { asking: true, lastRunAt: stamp(5) }),
  session('running-new', { state: 'running', lastRunAt: stamp(11) }),
  session('waiting', { state: 'waiting', lastRunAt: stamp(6) }),
  session('failed-new', { lastOutcome: 'failed', lastRunAt: stamp(12) }),
];

// Bug: the default order puts an idle session that ran a minute ago above one that is working or
// needs you, or breaks ties arbitrarily, or loses "newest first" among ties when reversed.
// Tier: High (pure ordering logic).
test('the Running sort lists open runs, then sessions needing you, then the rest, ties newest first', () => {
  expect(defaultSessionSort).toEqual({ key: 'running', direction: 'desc' });
  expect(order(mixed, 'desc')).toEqual([
    'running-new',
    'waiting',
    'asking-dispatched',
    'running-old',
    'failed-new',
    'asking-yours',
    'failed-old',
    'idle-new',
    'idle-old',
  ]);
});

test('the reversed Running sort reverses the tiers and keeps ties newest first', () => {
  expect(order(mixed, 'asc')).toEqual([
    'idle-new',
    'idle-old',
    'failed-new',
    'asking-yours',
    'failed-old',
    'running-new',
    'waiting',
    'asking-dispatched',
    'running-old',
  ]);
});
