import { expect, test } from 'bun:test';

import { sortedBy } from '../../library/logic/libraryLists';
import type { SessionView } from '../api/types';
import type { SessionRow } from './sessionList';
import {
  arrangeRows,
  chatRows,
  chipCount,
  defaultSessionSort,
  filterRows,
  rowOf,
  sessionColumns,
} from './sessionList';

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
  agentsRunning: 0,
  active: false,
  openToolName: null,
  pause: 'none',
  hold: null,
  handedTo: null,
  dispatched: false,
  verifiesTaskId: null,
  observes: null,
  hubVerifier: null,
  noProject: false,
  retired: false,
  replacedBySessionId: null,
  pinnedAccountId: null,
  accountId: 1,
  accountName: 'Claude',
  accountSource: 'default',
  ...over,
});

const order = (sessions: ReadonlyArray<SessionView>, direction: 'asc' | 'desc'): Array<string> =>
  sortedBy(
    sessions.map((one) =>
      rowOf(one, {
        agent: 'agent',
        project: 'project',
        handedTo: null,
        dispatchedBy: null,
      }),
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
  session('idle-parent', { agentsRunning: 1, active: true, lastRunAt: stamp(8) }),
];

// Bug: the default order puts an idle session that ran a minute ago above one that is working or
// needs you, or breaks ties arbitrarily, or loses "newest first" among ties when reversed.
// Tier: High (pure ordering logic).
test('the Running sort lists open runs, then sessions needing you, then the rest, ties newest first', () => {
  expect(order(mixed, 'desc')).toEqual([
    'running-new',
    'idle-parent',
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
    'idle-parent',
    'waiting',
    'asking-dispatched',
    'running-old',
  ]);
});

const rowsOf = (sessions: ReadonlyArray<SessionView>): Array<SessionRow> =>
  sessions.map((one) =>
    rowOf(one, { agent: 'agent', project: 'project', handedTo: null, dispatchedBy: null }),
  );

test('Medium: a session waiting on Chief or with a running agent below it is under Live and not under Idle', () => {
  const rows = rowsOf([
    session('asked', { state: 'waiting', askingOwner: true, active: true }),
    session('parent', { agentsRunning: 1, active: true }),
    session('child', { parentSessionId: 'parent', state: 'running', active: true }),
    session('finished', { state: 'idle', lastOutcome: 'finished' }),
  ]);
  expect(filterRows(rows, '', 'live').map((row) => row.session.id)).toEqual([
    'asked',
    'parent',
    'child',
  ]);
  expect(filterRows(rows, '', 'idle').map((row) => row.session.id)).toEqual(['finished']);
  expect(chipCount(rows, 'idle')).toBe(1);
  expect(chipCount(rows, 'live')).toBe(3);
});

test('Medium: an observer row follows the chat it watches, shows with it, and is no chat of its own', () => {
  const rows = rowsOf([
    session('older', { lastRunAt: stamp(1) }),
    session('watched', { lastRunAt: stamp(5), state: 'running', active: true }),
    session('observer-old', { mode: 'observe', observes: 'watched', lastRunAt: stamp(2) }),
    session('observer-new', { mode: 'observe', observes: 'watched', lastRunAt: stamp(4) }),
  ]);
  const ids = (shown: ReadonlyArray<SessionRow>): Array<string> =>
    shown.map((row) => row.session.id);
  expect(ids(chatRows(rows))).toEqual(['older', 'watched']);
  expect(ids(arrangeRows(rows, '', 'all', { key: 'recent', direction: 'desc' }))).toEqual([
    'watched',
    'observer-new',
    'observer-old',
    'older',
  ]);
  expect(ids(arrangeRows(rows, '', 'live', defaultSessionSort))).toEqual(['watched']);
  expect(ids(arrangeRows(rows, 'observer-old', 'all', defaultSessionSort))).toEqual([
    'watched',
    'observer-old',
  ]);
});

test('Medium: a retired chat is listed only under Retired, even when its observer is live', () => {
  const rows = rowsOf([
    session('retired-chat', { retired: true }),
    session('live-observer', { mode: 'observe', observes: 'retired-chat' }),
  ]);
  const ids = (chip: 'all' | 'live' | 'idle' | 'retired'): Array<string> =>
    arrangeRows(rows, '', chip, defaultSessionSort).map((row) => row.session.id);
  expect([ids('all'), ids('live'), ids('idle')]).toEqual([[], [], []]);
  expect(ids('retired')).toEqual(['retired-chat']);
  const bothRetired = rowsOf([
    session('retired-chat', { retired: true }),
    session('retired-observer', { mode: 'observe', observes: 'retired-chat', retired: true }),
  ]);
  expect(
    arrangeRows(bothRetired, '', 'retired', defaultSessionSort).map((row) => row.session.id),
  ).toEqual(['retired-chat', 'retired-observer']);
});
