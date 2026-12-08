import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { LiveWorkSnapshot, WorktreeLive } from '@shared/validation/LiveWork';
import type { WorktreeView } from '@shared/validation/Worktree';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';
import { sessionEntry } from '../sessions/testServer';

afterEach(cleanup);

const stamp = '2026-11-06T12:00:00.000Z';
const LEAD = '44444444-4444-4444-8444-444444444444';
const BUILDER = '55555555-5555-4555-8555-555555555555';

const worktree: WorktreeView = {
  id: 8,
  projectId: 1,
  kind: 'agent',
  sessionId: BUILDER,
  branch: 'phase-3-delete',
  baseBranch: 'dev',
  defaultBranch: 'main',
  path: '/worktrees/8',
  status: 'active',
  attention: null,
  prNumber: null,
  createdAt: stamp,
  updatedAt: stamp,
  mergedAt: null,
  removedAt: null,
};

const liveRow = (files: WorktreeLive['files']): WorktreeLive => ({
  projectId: 1,
  worktreeId: 8,
  branch: 'phase-3-delete',
  base: 'dev',
  sessionId: BUILDER,
  agentName: 'executor',
  ownerWorktree: false,
  files,
  writesPerMinute: [0, 0, 0, 0, 0, 0, 0, 1, 2, 3],
  updatedAt: stamp,
});

const changedFile = {
  path: 'client/state/delete.ts',
  status: 'modified',
  additions: 5,
  deletions: 2,
  baseRanges: [[10, 12]],
} satisfies WorktreeLive['files'][number];

const quietProject: LiveWorkSnapshot = {
  presence: [],
  worktrees: [liveRow([])],
  collisions: [],
};

// Medium tier (the Editor's live feed, ui-standards "Editor"). Catches: the socket not asking to
// watch the project, or the snapshot read before the hub says it watches (a change between the two
// is lost), the "no changes" line missing or staying once a file changes, a changed file's
// collision flag missing, the paused line missing when the socket drops or lingering once the hub
// watches again, and the chat dock not offering the lead's chat or its rail.
test('the Editor watches the project, shows what the feed says as it changes, and pauses and recovers when the socket drops', async () => {
  const server = fakeProjectsServer({
    secrets: {
      sessions: [
        sessionEntry(LEAD, { agentId: 1, state: 'idle' }),
        sessionEntry(BUILDER, { agentId: 2, state: 'running', parentSessionId: LEAD }),
      ],
    },
    worktrees: [worktree],
    live: { 1: quietProject },
  });
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  const tabs = await screen.findByRole('tablist', { name: 'ai-hub sections' });
  await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));
  const strips = await screen.findByRole('list', { name: 'Worktrees' });

  // nothing is read until the hub says it watches
  await server.openSockets();
  expect(server.sentFrames).toContainEqual({ type: 'liveWatch', projectId: 1 });
  expect(server.sent('GET', '/projects/1/live')).toEqual([]);
  await server.pushFrame({ type: 'liveWatching', projectId: 1 });
  await waitFor(() => expect(server.sent('GET', '/projects/1/live')).toHaveLength(1));
  expect((await screen.findByText(/No changes in any worktree yet/)).textContent).toBeTruthy();
  // the editor's roots say the worktree is locked: its strip offers to unlock it
  expect(within(strips).getByRole('button', { name: /^Unlock / })).toBeTruthy();

  // a file changes in the worktree, and the same file in another one: the line goes, ⚠ shows
  await server.pushFrame({ type: 'rowUpdated', kind: 'worktreeLive', row: liveRow([changedFile]) });
  await server.pushFrame({
    type: 'collisions',
    projectId: 1,
    collisions: [{ path: changedFile.path, worktreeIds: [8, 9], overlap: 'sameLines' }],
  });
  await waitFor(() => expect(screen.queryByText(/No changes in any worktree yet/)).toBeNull());
  expect(within(strips).getByText(/Collision:/)).toBeTruthy();

  // the socket drops: the page says so and keeps what it had; it opens and watches again
  await server.closeSockets();
  expect((await screen.findByText(/Live changes paused/)).textContent).toBeTruthy();
  expect(within(strips).getByText(/Collision:/)).toBeTruthy();
  await server.openSockets();
  await server.pushFrame({ type: 'liveWatching', projectId: 1 });
  await waitFor(() => expect(screen.queryByText(/Live changes paused/)).toBeNull());
  expect(server.sent('GET', '/projects/1/live')).toHaveLength(2);

  // the chat dock: the lead's chat is offered beside the code, and collapses to a rail and back
  const dock = screen.getByRole('complementary', { name: 'Chat' });
  await user.click(within(dock).getByRole('button', { name: 'Collapse the chat' }));
  await user.click(within(dock).getByRole('button', { name: 'Open the chat' }));
  expect(within(dock).getByRole('button', { name: 'Collapse the chat' })).toBeTruthy();
  expect(within(dock).getByRole('button', { name: /Main · / })).toBeTruthy();
});
