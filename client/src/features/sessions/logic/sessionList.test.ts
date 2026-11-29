import { expect, test } from 'bun:test';

import { sortedBy } from '../../library/logic/libraryLists';
import { projectRows } from '../SessionsPage';
import type { SessionView } from '../api/types';
import { chipCount, filterRows, liveSessionIds, rowOf, sessionColumns } from './sessionList';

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
  openToolName: null,
  pause: 'none',
  hold: null,
  handedTo: null,
  verifiesTaskId: null,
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
        live: false,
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
];

// Bug: the default order puts an idle session that ran a minute ago above one that is working or
// needs you, or breaks ties arbitrarily, or loses "newest first" among ties when reversed.
// Tier: High (pure ordering logic).
test('the Running sort lists open runs, then sessions needing you, then the rest, ties newest first', () => {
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

// Bug: a hand-over makes the receiver the session's dispatcher, so a session the owner handed to
// another session of the same project reads as a same-project dispatch and drops off the project's
// Sessions tab, though it is the owner's own. Tier: High (pure row selection).
test("a project's rows are its leads, then the sessions handed over in it, each once", () => {
  const lead = session('lead', { projectId: 7, createdAt: stamp(1) });
  const dispatched = session('dispatched', { projectId: 7, parentSessionId: 'lead' });
  const handedInProject = session('handed-in-project', {
    projectId: 7,
    parentSessionId: 'lead',
    handedTo: 'lead',
    createdAt: stamp(2),
  });
  const handedAndLead = session('handed-lead', {
    projectId: 7,
    parentSessionId: 'elsewhere',
    handedTo: 'elsewhere',
    createdAt: stamp(3),
  });
  const elsewhere = session('elsewhere', { projectId: 8, createdAt: stamp(0) });
  const handedElsewhere = session('handed-elsewhere', {
    projectId: 8,
    parentSessionId: 'lead',
    handedTo: 'lead',
  });

  expect(
    projectRows(
      [lead, dispatched, handedInProject, handedAndLead, elsewhere, handedElsewhere],
      7,
    ).map((row) => row.id),
  ).toEqual(['lead', 'handed-lead', 'handed-in-project']);
});

// Bug: an idle session whose agents are running (Chief of Staff while its children work) shows a
// still dot and drops out of the Live filter and count. Tier: Low (pure list rule, named by Chief).
const liveCases: ReadonlyArray<{
  readonly name: string;
  readonly sessions: ReadonlyArray<SessionView>;
  readonly live: ReadonlyArray<string>;
}> = [
  {
    name: 'idle with a running child',
    sessions: [session('top', {}), session('child', { parentSessionId: 'top', state: 'running' })],
    live: ['top', 'child'],
  },
  {
    name: 'idle with a running grandchild',
    sessions: [
      session('top', {}),
      session('child', { parentSessionId: 'top' }),
      session('grandchild', { parentSessionId: 'child', state: 'waiting' }),
    ],
    live: ['top', 'child', 'grandchild'],
  },
  {
    name: 'idle with only idle descendants',
    sessions: [session('top', {}), session('child', { parentSessionId: 'top' })],
    live: [],
  },
  {
    name: 'running itself, its idle parent live and a sibling not',
    sessions: [
      session('top', {}),
      session('child', { parentSessionId: 'top', state: 'running' }),
      session('sibling', { parentSessionId: 'top' }),
    ],
    live: ['top', 'child'],
  },
  {
    name: 'a parent loop, with and without a running member',
    sessions: [
      session('a', { parentSessionId: 'b' }),
      session('b', { parentSessionId: 'a' }),
      session('c', { parentSessionId: 'd' }),
      session('d', { parentSessionId: 'c', state: 'running' }),
    ],
    live: ['c', 'd'],
  },
];

for (const { name, sessions, live } of liveCases) {
  test(`live sessions: ${name}`, () => {
    expect([...liveSessionIds(sessions)].sort()).toEqual([...live].sort());
  });
}

// Bug: an idle session with a running child is counted under Idle as well as Live, so it shows
// under both filters. Tier: Low (named by Chief with the liveness rule above).
test('an idle session with a running child is under Live and not under Idle', () => {
  const sessions = [
    session('top', {}),
    session('child', { parentSessionId: 'top', state: 'running' }),
  ];
  const live = liveSessionIds(sessions);
  const rows = sessions.map((one) =>
    rowOf(one, {
      agent: 'agent',
      project: 'project',
      handedTo: null,
      dispatchedBy: null,
      live: live.has(one.id),
    }),
  );
  expect(filterRows(rows, '', 'live').map((row) => row.session.id)).toEqual(['top', 'child']);
  expect(filterRows(rows, '', 'idle')).toEqual([]);
  expect(chipCount(rows, 'idle')).toBe(0);
});
