import { expect, test } from 'bun:test';

import type { SessionView } from '@/features/sessions/api/types';
import type { WorktreeView } from '@shared/validation/Worktree';

import { sessionEntry } from '../../sessions/testServer';
import { baseOf, pickedRow, worktreeRows } from './worktrees';

const stamp = '2026-11-06T12:00:00.000Z';
const NOW = Date.parse(stamp) + 2 * 3_600_000;

const worktree = (
  id: number,
  sessionId: string | null,
  kind: WorktreeView['kind'] = 'agent',
): WorktreeView => ({
  id,
  projectId: 1,
  kind,
  sessionId,
  branch: `branch-${id}`,
  baseBranch: 'dev',
  defaultBranch: 'main',
  path: `/worktrees/${id}`,
  status: 'active',
  attention: null,
  prNumber: null,
  createdAt: stamp,
  updatedAt: stamp,
  mergedAt: null,
  removedAt: null,
});

const SESSION = '77777777-7777-4777-8777-777777777777';

// Medium tier (which worktree carries the running band). Catches: an agent mid-run left without the
// band (one waiting on agents it dispatched writes again the moment they answer, so the owner's
// edits race it unwarned), a finished or vanished agent's worktree shown as still running, or an
// agent blocked on the owner's question read as waiting on its dispatcher or as still working.
test.each([
  ['working', { state: 'running' }, { running: true, dot: 'run', sub: 'agent · working now' }],
  [
    'waiting on agents it dispatched',
    { state: 'waiting' },
    { running: true, dot: 'run', sub: 'agent · waiting on agents it dispatched' },
  ],
  [
    'asking its dispatcher',
    { state: 'idle', asking: true, parentSessionId: SESSION.replace('7', '8') },
    { running: false, dot: 'wait', sub: 'agent · waiting on its dispatcher' },
  ],
  [
    'blocked on a question to the owner',
    {
      state: 'waiting',
      askingOwner: true,
      asking: true,
      parentSessionId: SESSION.replace('7', '8'),
    },
    { running: false, dot: 'wait', state: 'need', sub: 'agent · waiting for you' },
  ],
  [
    'finished and reported',
    { state: 'idle', lastOutcome: 'finished', parentSessionId: SESSION.replace('7', '8') },
    { running: false, dot: null, sub: 'agent · done' },
  ],
  ['gone', null, { running: false, dot: null, sub: 'agent · its session is gone' }],
] as const)('an agent %s', (_what, session, expected) => {
  const sessions: Array<SessionView> =
    session === null ? [] : [sessionEntry(SESSION, { agentId: 1, ...session })];

  const [row] = worktreeRows(1, [worktree(5, SESSION)], {
    sessions,
    agentName: () => 'executor',
    now: NOW,
  });

  expect(row).toMatchObject(expected);
});

// Medium tier (which worktree the Editor opens, and what the tab counts after a reload). Catches:
// the owner's own worktree not listed first or not opened when nothing was picked, two of the
// owner's out of newest-first order, a pick on this visit overridden by the owner's, or, with none
// of the owner's, the running agent's no longer the one that opens.
test('the owner’s worktrees come first, newest first, and the first of them opens unless another was picked', () => {
  const sessions = [sessionEntry(SESSION, { agentId: 1, state: 'running' })];
  const older = { ...worktree(3, null, 'owner'), createdAt: '2026-11-06T09:00:00.000Z' };
  const agents = [worktree(1, null), worktree(2, SESSION)];
  const ids = (rows: ReadonlyArray<{ worktree: WorktreeView }>): Array<number> =>
    rows.map((row) => row.worktree.id);

  const context = { sessions, agentName: () => 'executor', now: NOW };
  const agentsOnly = worktreeRows(1, agents, context);
  const withMine = worktreeRows(1, [...agents, older, worktree(4, null, 'owner')], context);

  expect([ids(agentsOnly), pickedRow(agentsOnly, undefined)?.worktree.id]).toEqual([[2, 1], 2]);
  expect(ids(withMine)).toEqual([4, 3, 2, 1]);
  expect(pickedRow(withMine, undefined)).toMatchObject({
    mine: true,
    name: 'yours · branch-4',
    sub: 'your worktree · branched from dev 2h ago',
    running: false,
  });
  expect(pickedRow(withMine, 2)?.worktree.id).toBe(2);
});

// Medium tier (the picker's "New worktree from" rows). Catches: a base that is the default branch
// named as its own row beside "from the default branch" (the same thing twice), a base that is not
// the default (or a default the hub could not read) dropped, or a project with no worktree given one.
test.each([
  ['it is not the default branch', 'dev', 'main', 'dev'],
  ['it is the default branch', 'main', 'main', null],
  ['the default branch is not known', 'dev', null, 'dev'],
] as const)(
  'the base to make from is named when %s',
  (_what, baseBranch, defaultBranch, expected) => {
    const context = { sessions: [], agentName: () => null, now: NOW };

    const rows = worktreeRows(
      1,
      [{ ...worktree(5, null, 'owner'), baseBranch, defaultBranch }],
      context,
    );

    expect([baseOf(rows), baseOf([])]).toEqual([expected, null]);
  },
);
