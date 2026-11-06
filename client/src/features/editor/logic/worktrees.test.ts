import { expect, test } from 'bun:test';

import type { SessionView } from '@/features/sessions/api/types';
import type { WorktreeView } from '@shared/validation/Worktree';

import { sessionEntry } from '../../sessions/testServer';
import { worktreeRows } from './worktrees';

const stamp = '2026-11-06T12:00:00.000Z';

const worktree = (id: number, sessionId: string | null): WorktreeView => ({
  id,
  projectId: 1,
  sessionId,
  branch: `branch-${id}`,
  baseBranch: 'dev',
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
// edits race it unwarned), or a finished or vanished agent's worktree shown as still running.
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
    'finished and reported',
    { state: 'idle', lastOutcome: 'finished', parentSessionId: SESSION.replace('7', '8') },
    { running: false, dot: null, sub: 'agent · done' },
  ],
  ['gone', null, { running: false, dot: null, sub: 'agent · its session is gone' }],
] as const)('an agent %s', (_what, session, expected) => {
  const sessions: Array<SessionView> =
    session === null ? [] : [sessionEntry(SESSION, { agentId: 1, ...session })];

  const [row] = worktreeRows(1, [worktree(5, SESSION)], sessions, () => 'executor');

  expect(row).toMatchObject(expected);
});
