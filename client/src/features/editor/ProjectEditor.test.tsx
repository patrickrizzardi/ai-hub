import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { WorktreeChangesView, WorktreeView } from '@shared/validation/Worktree';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';
import { sessionEntry } from '../sessions/testServer';

afterEach(cleanup);

const stamp = '2026-11-06T12:00:00.000Z';
const RUNNING = '55555555-5555-4555-8555-555555555555';
const WAITING = '66666666-6666-4666-8666-666666666666';

const worktree = (
  id: number,
  sessionId: string,
  branch: string,
  baseBranch = 'dev',
): WorktreeView => ({
  id,
  projectId: 1,
  kind: 'agent',
  sessionId,
  branch,
  baseBranch,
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

const changes = (worktreeId: number, paths: ReadonlyArray<string>): WorktreeChangesView => ({
  worktreeId,
  branch: 'branch',
  merging: false,
  files: paths.map((path) => ({ path, status: 'M', added: 3, removed: 1 })),
  token: `token-${worktreeId}`,
});

type Server = ReturnType<typeof fakeProjectsServer>;

// the picker's other two ways to make a worktree, run from the one of yours the editor has open
const makeFromOtherBases = async (
  user: ReturnType<typeof userEvent.setup>,
  editor: HTMLElement,
  server: Server,
): Promise<void> => {
  // from the default branch it posts no base; from a typed one it posts that base, trimmed, and an
  // empty field makes nothing; a base the hub refuses shows its error and makes nothing else
  const openPicker = async (): Promise<void> => {
    await user.click(within(editor).getByRole('button', { name: /^Worktree: yours/ }));
  };
  // Escape closes the picker with focus back on its button (which is mounted again as it closes)
  await openPicker();
  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(
    within(editor).getByRole('button', { name: /^Worktree: yours/ }),
  );

  await openPicker();
  await user.click(
    within(editor).getByRole('option', { name: /New worktree from the default branch/ }),
  );
  await waitFor(() =>
    expect(server.sent('POST', '/projects/1/worktrees')).toEqual([{ base: 'dev' }, {}]),
  );
  await waitFor(() =>
    expect(server.sent('POST', '/projects/1/editor').at(-1)).toEqual({ worktreeId: 103 }),
  );

  await openPicker();
  const typed = within(editor).getByRole('textbox', {
    name: 'New worktree from a branch you type',
  });
  await user.type(typed, '{Enter}');
  server.failNext('POST', '/projects/1/worktrees', 409, {
    error: 'The base branch nope does not exist on GitHub.',
  });
  await user.type(typed, ' nope {Enter}');
  expect((await within(editor).findByRole('alert')).textContent).toContain(
    'The base branch nope does not exist on GitHub.',
  );
  // the whole list, read once the refused post has answered: the empty Enter before it posted nothing
  expect(server.sent('POST', '/projects/1/worktrees')).toEqual([
    { base: 'dev' },
    {},
    { base: 'nope' },
  ]);

  // a base the hub's schema refuses answers 400: the reason in its issues names the branch
  server.failNext('POST', '/projects/1/worktrees', 400, {
    error: 'Invalid input',
    issues: [{ path: 'base', message: 'base must be a branch name, but "bad..name" is not one.' }],
  });
  await user.click(within(editor).getByRole('button', { name: 'Dismiss' }));
  await openPicker();
  const malformed = within(editor).getByRole('textbox', {
    name: 'New worktree from a branch you type',
  });
  await user.clear(malformed);
  await user.type(malformed, 'bad..name{Enter}');
  expect((await within(editor).findByRole('alert')).textContent).toContain('"bad..name"');

  // a dropped connection rejects fetch with a TypeError, which has no issues: the band words it
  // instead of the render throwing
  server.dropNext('POST', '/projects/1/worktrees');
  await user.click(within(editor).getByRole('button', { name: 'Dismiss' }));
  await openPicker();
  const dropped = within(editor).getByRole('textbox', {
    name: 'New worktree from a branch you type',
  });
  await user.clear(dropped);
  await user.type(dropped, 'release/1{Enter}');
  expect((await within(editor).findByRole('alert')).textContent).toContain(
    'The connection dropped before the hub answered',
  );

  await user.click(within(editor).getByRole('button', { name: 'Dismiss' }));
  await openPicker();
  const retyped = within(editor).getByRole('textbox', {
    name: 'New worktree from a branch you type',
  });
  await user.clear(retyped);
  await user.type(retyped, 'release/2');
  await user.click(within(editor).getByRole('button', { name: 'Create' }));
  await waitFor(() =>
    expect(server.sent('POST', '/projects/1/worktrees').at(-1)).toEqual({ base: 'release/2' }),
  );
};

// Medium tier (the Editor tab's flow). Catches: the tab not opening the editor of the worktree it
// shows, a frame that never takes the url the ready push carries or loads it without its sign-in
// ticket, a frame mounted again that reuses a spent ticket or never asks again after a refusal, the amber band missing over a running agent's worktree or shown over a waiting one, a
// switch that does not open the other worktree's editor, Keep for later stopping the editor or dropping the flag on the tab, and "New
// worktree from <base>" not asking the hub for one from the base it names, or not opening it.
test('the Editor opens a running agent’s worktree under the band, switches to a waiting one, keeps its files for later, and makes a worktree of yours', async () => {
  const server = fakeProjectsServer({
    secrets: {
      sessions: [
        sessionEntry(RUNNING, { agentId: 1, state: 'running' }),
        sessionEntry(WAITING, {
          agentId: 2,
          state: 'idle',
          asking: true,
          parentSessionId: RUNNING,
        }),
      ],
    },
    worktrees: [worktree(7, WAITING, 'delete-flow-tests'), worktree(8, RUNNING, 'phase-3-delete')],
    changes: {
      7: changes(7, ['client/state/sessions.test.ts']),
      8: changes(8, ['client/state/delete.ts', 'client/state/sessions.ts']),
    },
  });
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  const tabs = await screen.findByRole('tablist', { name: 'ai-hub sections' });

  await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));

  const editor = screen.getByRole('tabpanel', { name: /^Editor/ });
  expect((await within(editor).findByRole('note')).textContent).toContain(
    'In executor’s worktree while it is still running',
  );
  expect(server.sent('POST', '/projects/1/editor')).toEqual([{ worktreeId: 8 }]);
  await server.pushEditor({
    projectId: 1,
    worktreeId: 8,
    state: 'ready',
    reason: null,
    url: 'http://editor.test/launch-8/',
  });
  expect((await within(editor).findByTitle(/^VS Code: ai-hub/)).getAttribute('src')).toBe(
    'http://editor.test/launch-8/?ticket=ticket-8-1',
  );

  // the frame mounted again (away to another worktree and back) asks for a new ticket, never
  // reusing the spent one, and a refused ticket offers Try again, which asks once more
  const ticketRoute = '/projects/1/editor/8/ticket';
  server.failNext('POST', ticketRoute, 409, { error: 'That editor is not ready' });
  await user.click(within(editor).getByRole('button', { name: /^Worktree: executor/ }));
  await user.click(within(editor).getByRole('option', { name: /recon · delete-flow-tests/ }));
  await within(editor).findByText('1 file changed · not committed');
  await user.click(within(editor).getByRole('button', { name: /^Worktree: recon/ }));
  await user.click(within(editor).getByRole('option', { name: /executor · phase-3-delete/ }));
  await within(editor).findByText('The editor did not open');
  await user.click(within(editor).getByRole('button', { name: 'Try again' }));
  expect((await within(editor).findByTitle(/^VS Code: ai-hub/)).getAttribute('src')).toBe(
    'http://editor.test/launch-8/?ticket=ticket-8-2',
  );
  expect(server.sent('POST', ticketRoute)).toHaveLength(3);

  await user.click(within(editor).getByRole('button', { name: /^Worktree: executor/ }));
  await user.click(within(editor).getByRole('option', { name: /recon · delete-flow-tests/ }));

  await within(editor).findByText('1 file changed · not committed');
  expect(server.sent('POST', '/projects/1/editor')).toEqual([{ worktreeId: 8 }, { worktreeId: 7 }]);
  expect(within(editor).queryByRole('note')).toBeNull();

  await user.click(within(editor).getByRole('button', { name: 'Close editor' }));
  const prompt = await screen.findByRole('dialog', { name: '1 file changed, not committed' });
  await user.click(within(prompt).getByRole('button', { name: 'Keep for later' }));

  await waitFor(() =>
    expect(within(tabs).getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe(
      'true',
    ),
  );
  expect(server.sent('DELETE', '/projects/1/editor/7')).toEqual([]);
  expect(within(tabs).getByRole('tab', { name: /^Editor/ }).textContent).toBe('Editor1');

  await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));
  await user.click(within(editor).getByRole('button', { name: /^Worktree: recon/ }));
  await user.click(within(editor).getByRole('option', { name: /New worktree from dev/ }));

  await within(editor).findByRole('button', { name: 'Worktree: yours · patrick-1' });
  expect(server.sent('POST', '/projects/1/worktrees')).toEqual([{ base: 'dev' }]);
  expect(server.sent('POST', '/projects/1/editor').at(-1)).toEqual({ worktreeId: 102 });
});

// Medium tier (the Editor tab's picker). Catches: the default-branch and typed-branch options
// sending a base they should not (or none), making one from an empty or refused name, a refusal
// that does not name the branch, or a dropped connection that crashes the failure band instead of
// being worded. Its own test, started from one worktree of yours, so the flow above and this one
// each stay well inside the suite's one second.
test('the picker makes a worktree from the default branch or a typed base, and words each refusal', async () => {
  const server = fakeProjectsServer({
    secrets: {
      sessions: [
        sessionEntry(RUNNING, { agentId: 1, state: 'running' }),
        sessionEntry(WAITING, { agentId: 2, state: 'idle', parentSessionId: RUNNING }),
      ],
    },
    // two seeded, so the fake hub numbers the ones made here 102 and 103, as makeFromOtherBases reads
    worktrees: [worktree(7, WAITING, 'delete-flow-tests'), worktree(8, RUNNING, 'phase-3-delete')],
    changes: { 7: changes(7, []), 8: changes(8, ['client/state/delete.ts']) },
  });
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  const tabs = await screen.findByRole('tablist', { name: 'ai-hub sections' });
  await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));
  const editor = screen.getByRole('tabpanel', { name: /^Editor/ });

  await user.click(await within(editor).findByRole('button', { name: /^Worktree: executor/ }));
  await user.click(within(editor).getByRole('option', { name: /New worktree from dev/ }));
  await within(editor).findByRole('button', { name: 'Worktree: yours · patrick-1' });

  await makeFromOtherBases(user, editor, server);
});

// Medium tier (the Editor tab's picker). Catches: "from <branch>" and "from the default branch" both
// shown when the first worktree's base is the default branch (two rows doing the same thing), or the
// "from <branch>" row hidden for a base that is not the default (the only way to make one from it).
test.each([
  ['the default branch', 'main', [/New worktree from the default branch/]],
  ['another branch', 'dev', [/New worktree from dev/, /New worktree from the default branch/]],
])(
  'the picker, with the first base being %s, shows its rows to make from',
  async (_name, base, rows) => {
    const server = fakeProjectsServer({
      secrets: { sessions: [sessionEntry(RUNNING, { agentId: 1, state: 'running' })] },
      worktrees: [worktree(8, RUNNING, 'phase-3-delete', base)],
      changes: { 8: changes(8, []) },
    });
    const user = userEvent.setup({ delay: null });
    render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
    const tabs = await screen.findByRole('tablist', { name: 'ai-hub sections' });
    await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));
    const editor = screen.getByRole('tabpanel', { name: /^Editor/ });

    await user.click(await within(editor).findByRole('button', { name: /^Worktree: executor/ }));

    const making = within(editor).getAllByRole('option', { name: /^New worktree from/ });
    expect(making).toHaveLength(rows.length);
    rows.forEach((row, index) => expect(making[index]?.textContent).toMatch(row));
  },
);
