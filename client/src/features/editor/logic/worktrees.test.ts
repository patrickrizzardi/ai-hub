import { expect, test } from 'bun:test';

import type { SessionView } from '@/features/sessions/api/types';
import type { WorktreeView } from '@shared/validation/Worktree';

import { sessionEntry } from '../../sessions/testServer';
import { commitTargetRow, worktreeRows } from './worktrees';

const stamp = '2026-11-06T12:00:00.000Z';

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

// Medium tier (which worktree is marked running, which unlocks say its agent is still working in).
// Catches: an agent mid-run left unmarked (one waiting on agents it dispatched writes again the
// moment they answer, so the owner's saves race it unwarned), a finished or vanished agent's
// worktree shown as still running, or an agent blocked on the owner's question read as waiting on
// its dispatcher or as still working.
test.each([
  ['working', { state: 'running' }, { running: true, live: true, state: 'run' }],
  [
    'waiting on agents it dispatched',
    { state: 'waiting' },
    { running: true, live: true, state: 'run' },
  ],
  [
    'asking its dispatcher',
    { state: 'idle', asking: true, parentSessionId: SESSION.replace('7', '8') },
    { running: false, live: true, state: 'wait' },
  ],
  [
    'blocked on a question to the owner',
    {
      state: 'waiting',
      askingOwner: true,
      asking: true,
      parentSessionId: SESSION.replace('7', '8'),
    },
    { running: false, live: true, state: 'need' },
  ],
  [
    'finished and reported',
    { state: 'idle', lastOutcome: 'finished', parentSessionId: SESSION.replace('7', '8') },
    { running: false, live: false, state: 'done' },
  ],
  ['gone', null, { running: false, live: false, state: null }],
] as const)('an agent %s', (_what, session, expected) => {
  const sessions: Array<SessionView> =
    session === null ? [] : [sessionEntry(SESSION, { agentId: 1, ...session })];

  const [row] = worktreeRows(1, [worktree(5, SESSION)], {
    sessions,
    agentName: () => 'executor',
  });

  expect(row).toMatchObject(expected);
});

const context = { sessions: [], agentName: () => null };
const ids = (rows: ReadonlyArray<{ worktree: WorktreeView }>): Array<number> =>
  rows.map((row) => row.worktree.id);

// Medium tier (the order the strips show, and which worktree Commit… acts on). Catches: the
// owner's own worktrees not listed first or two of them out of newest-first order, and a running
// agent's listed after an idle one.
test('the owner’s worktrees come first, newest first, then the agents running before the rest', () => {
  const sessions = [sessionEntry(SESSION, { agentId: 1, state: 'running' })];
  const older = { ...worktree(3, null, 'owner'), createdAt: '2026-11-06T09:00:00.000Z' };

  const rows = worktreeRows(
    1,
    [worktree(1, null), worktree(2, SESSION), older, worktree(4, null, 'owner')],
    {
      sessions,
      agentName: () => 'executor',
    },
  );

  expect(ids(rows)).toEqual([4, 3, 2, 1]);
});

// High tier (the commit target is where a commit lands, so a wrong pick commits to the wrong
// branch). Catches: a pick of an agent's worktree becoming the target (Commit… acts on yours only),
// a pick that is gone being kept, no pick not falling back to the newest of yours, and a project with
// none of yours given a target.
test('Commit… acts on the picked worktree of yours, else your newest, never an agent’s or none', () => {
  const rows = worktreeRows(
    1,
    [
      worktree(1, null),
      worktree(3, null, 'owner'),
      { ...worktree(4, null, 'owner'), createdAt: '2026-11-06T13:00:00.000Z' },
    ],
    context,
  );

  expect(commitTargetRow(rows, undefined)?.worktree.id).toBe(4);
  expect(commitTargetRow(rows, 3)?.worktree.id).toBe(3);
  expect(commitTargetRow(rows, 1)?.worktree.id).toBe(4);
  expect(commitTargetRow(rows, 99)?.worktree.id).toBe(4);
  expect(commitTargetRow(worktreeRows(1, [worktree(1, null)], context), undefined)).toBeNull();
});
