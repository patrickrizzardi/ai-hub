import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, jest, test } from 'bun:test';

import type { EditorRoot, EditorView } from '@shared/validation/Editor';
import type { LiveWorkSnapshot } from '@shared/validation/LiveWork';
import type { WorktreeChangesView, WorktreeView } from '@shared/validation/Worktree';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';
import { sessionEntry } from '../sessions/testServer';

afterEach(cleanup);

const stamp = '2026-11-06T12:00:00.000Z';
const RUNNING = '55555555-5555-4555-8555-555555555555';
const WAITING = '66666666-6666-4666-8666-666666666666';

const agentWorktree = (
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

const ownWorktree = (id: number, branch: string, createdAt = stamp): WorktreeView => ({
  ...agentWorktree(id, RUNNING, branch, 'main'),
  kind: 'owner',
  sessionId: null,
  createdAt,
});

const changes = (worktreeId: number, paths: ReadonlyArray<string>): WorktreeChangesView => ({
  worktreeId,
  branch: 'branch',
  merging: false,
  files: paths.map((path) => ({ path, status: 'M', added: 3, removed: 1 })),
  token: `token-${worktreeId}`,
});

/** The editor's roots as the hub lists them: yours writable, the agents' read-only unless unlocked or unattached. */
const roots = (
  rows: ReadonlyArray<WorktreeView>,
  {
    unlocked = [],
    unattached = [],
  }: { unlocked?: ReadonlyArray<number>; unattached?: ReadonlyArray<number> } = {},
): Array<EditorRoot> =>
  rows.map((row) => ({
    worktreeId: row.id,
    branch: row.branch,
    ownerWorktree: row.kind === 'owner',
    access: row.kind === 'owner' || unlocked.includes(row.id) ? 'rw' : 'ro',
    attached: !unattached.includes(row.id),
  }));

const ready = (launch: string, editorRoots: Array<EditorRoot>): EditorView => ({
  projectId: 1,
  state: 'ready',
  reason: null,
  url: `http://editor.test/${launch}/`,
  roots: editorRoots,
});

const openEditor = async (
  server: ReturnType<typeof fakeProjectsServer>,
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLElement> => {
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  const tabs = await screen.findByRole('tablist', { name: 'ai-hub sections' });
  await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));
  return screen.getByRole('tabpanel', { name: /^Editor/ });
};

const agent = agentWorktree(7, RUNNING, 'delete-flow-tests');
const mine = ownWorktree(20, 'patrick-shop', '2026-11-06T12:05:00.000Z');
const mineEarlier = ownWorktree(21, 'patrick-fix');
const sessions = [
  sessionEntry(RUNNING, { agentId: 1, state: 'idle' }),
  sessionEntry(WAITING, { agentId: 2, state: 'idle' }),
];
const everyone = [agent, mine, mineEarlier];

// Medium tier (the Editor tab's one frame). Catches: the iframe mounted again when a worktree is
// picked (the old per-worktree editor), a pick asking the hub for another editor or ticket, Commit…
// acting on a worktree other than the one picked, and Commit… being the solid (primary) button.
test('picking one of your worktrees keeps the one VS Code frame and moves only what Commit… acts on', async () => {
  const server = fakeProjectsServer({
    secrets: { sessions },
    worktrees: everyone,
    changes: { 20: changes(20, []), 21: changes(21, ['client/state/delete.ts']) },
  });
  const user = userEvent.setup({ delay: null });
  const editor = await openEditor(server, user);
  expect(await within(editor).findByText('Starting VS Code')).toBeTruthy();
  await server.pushEditor(ready('launch-1', roots(everyone)));
  const frame = await within(editor).findByTitle(/^VS Code: ai-hub/);
  expect(frame.getAttribute('src')).toBe('http://editor.test/launch-1/?ticket=ticket-1-1');

  // the newest of yours is picked to start with: nothing uncommitted there, so Commit… is off
  const target = screen.getByRole('button', { name: 'Commit to patrick-shop' });
  expect(screen.getByRole('button', { name: 'Commit…' }).hasAttribute('disabled')).toBe(true);
  await user.click(target);
  await user.click(screen.getByRole('radio', { name: /patrick-fix/ }));

  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Commit to patrick-fix' })).toBeTruthy(),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Commit…' }).hasAttribute('disabled')).toBe(false),
  );
  expect(screen.getByRole('button', { name: 'Commit…' }).className).not.toContain('bg-acc');
  expect(within(editor).getByTitle(/^VS Code: ai-hub/)).toBe(frame);
  expect(server.sent('POST', '/projects/1/editor')).toHaveLength(1);
  expect(server.sent('POST', '/projects/1/editor/ticket')).toHaveLength(1);

  // Close editor asks what to do with the files, and Keep for later leaves the editor running
  await user.click(screen.getByRole('button', { name: 'Close editor' }));
  const prompt = await screen.findByRole('dialog', { name: '1 file changed, not committed' });
  await user.click(within(prompt).getByRole('button', { name: 'Keep for later' }));
  const tabs = screen.getByRole('tablist', { name: 'ai-hub sections' });
  await waitFor(() =>
    expect(within(tabs).getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe(
      'true',
    ),
  );
  expect(server.sent('DELETE', '/projects/1/editor')).toEqual([]);
});

// Medium tier (Unlock / Lock, docs/editor.md "Unlocking and locking"). Catches: the confirm missing
// or restarting without being asked, the strip not saying it is busy, the restarting note or the
// frame's reload missing, no amber band over an unlocked worktree, and Lock not going back.
test('unlocking an agent’s worktree asks, restarts VS Code, shows the band, and locking goes back', async () => {
  const server = fakeProjectsServer({ secrets: { sessions }, worktrees: everyone });
  const user = userEvent.setup({ delay: null });
  const editor = await openEditor(server, user);
  await server.pushEditor(ready('launch-1', roots(everyone)));
  const first = await within(editor).findByTitle(/^VS Code: ai-hub/);

  await user.click(screen.getByRole('button', { name: 'Unlock executor’s worktree' }));
  const confirm = await screen.findByRole('dialog', { name: 'Unlock executor’s worktree?' });
  expect(server.sent('POST', '/projects/1/editor/worktrees/7/unlock')).toEqual([]);
  await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'Unlock executor’s worktree?' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Unlock executor’s worktree' }));
  await user.click(screen.getByRole('button', { name: 'Unlock and restart' }));
  await waitFor(() =>
    expect(server.sent('POST', '/projects/1/editor/worktrees/7/unlock')).toHaveLength(1),
  );
  expect(
    (await within(editor).findByText(/^Restarting VS Code to unlock/)).textContent,
  ).toBeTruthy();
  expect(
    within(screen.getByRole('list', { name: 'Worktrees' })).getByText('Unlocking…'),
  ).toBeTruthy();
  expect(first.isConnected).toBe(false);

  await server.pushEditor(ready('launch-1-2', roots(everyone, { unlocked: [7] })));
  const second = await within(editor).findByTitle(/^VS Code: ai-hub/);
  expect(second).not.toBe(first);
  expect(second.getAttribute('src')).toContain('ticket=ticket-1-2');
  const band = screen.getByRole('note');
  expect(band.textContent).toContain('delete-flow-tests');

  await user.click(within(band).getByRole('button', { name: /^Lock .* again…/ }));
  await user.click(screen.getByRole('button', { name: 'Lock and restart' }));
  await waitFor(() =>
    expect(server.sent('POST', '/projects/1/editor/worktrees/7/lock')).toHaveLength(1),
  );
  await server.pushEditor(ready('launch-1-3', roots(everyone)));
  await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
  expect(screen.getByRole('button', { name: 'Unlock executor’s worktree' })).toBeTruthy();
});

const lateWorktree = agentWorktree(9, WAITING, 'late-branch');
const lateLive: LiveWorkSnapshot = {
  presence: [],
  worktrees: [
    {
      projectId: 1,
      worktreeId: 9,
      branch: 'late-branch',
      base: 'dev',
      sessionId: WAITING,
      agentName: 'recon',
      ownerWorktree: false,
      files: [
        { path: 'docs/editor.md', status: 'modified', additions: 4, deletions: 1, baseRanges: [] },
      ],
      writesPerMinute: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      updatedAt: stamp,
    },
  ],
  collisions: [],
};

// Medium tier (Attach). Catches: an unattached strip drawn as an ordinary locked one, the card
// missing, "Open one to attach" not attaching, and Attach and restart not asking the hub to attach.
test('a worktree made after VS Code started shows unattached, and opening its file or Attach restarts VS Code with it', async () => {
  const rows = [...everyone, lateWorktree];
  const server = fakeProjectsServer({
    secrets: { sessions },
    worktrees: rows,
    unattached: [9],
    live: { 1: lateLive },
  });
  const user = userEvent.setup({ delay: null });
  const editor = await openEditor(server, user);
  await server.openSockets();
  await server.pushFrame({ type: 'liveWatching', projectId: 1 });
  await server.pushEditor(ready('launch-1', roots(rows, { unattached: [9] })));
  await within(editor).findByTitle(/^VS Code: ai-hub/);

  const strips = screen.getByRole('list', { name: 'Worktrees' });
  expect(within(strips).getByText('not in VS Code')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Attach recon’s worktree' }));
  const card = await screen.findByRole('dialog', { name: /recon/ });
  expect(card.textContent).toContain('Not in VS Code yet');
  await user.click(within(card).getByRole('button', { name: 'docs/editor.md' }));

  await waitFor(() => expect(server.sent('POST', '/projects/1/editor/attach')).toHaveLength(1));
  expect(within(strips).getByText('Attaching…')).toBeTruthy();
  expect((await within(editor).findByText(/^Restarting VS Code to add/)).textContent).toBeTruthy();
  await server.pushEditor(ready('launch-1-2', roots(rows)));
  await waitFor(() => expect(within(strips).queryByText('Attaching…')).toBeNull());
  expect(within(strips).getByRole('button', { name: 'Unlock recon’s worktree' })).toBeTruthy();
});

// Medium tier (Your worktrees). Catches: a new worktree posted with a base it should not have (or
// none), made from an empty name, a refusal that does not name the branch or crashes the band, a
// made worktree not becoming the one picked, or not being added to VS Code by an attach.
test('Your worktrees makes one from the default branch or a typed base, picks it, adds it to VS Code, and words each refusal', async () => {
  const server = fakeProjectsServer({ secrets: { sessions }, worktrees: [agent, mineEarlier] });
  const user = userEvent.setup({ delay: null });
  const editor = await openEditor(server, user);
  await server.pushEditor(ready('launch-1', roots([agent, mineEarlier])));
  await within(editor).findByTitle(/^VS Code: ai-hub/);
  const openPopover = async (): Promise<HTMLElement> => {
    await user.click(screen.getByRole('button', { name: /^Commit to/ }));
    return screen.findByRole('dialog', { name: 'Your worktrees' });
  };

  let popover = await openPopover();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Your worktrees' })).toBeNull();

  popover = await openPopover();
  await user.click(within(popover).getByRole('button', { name: '+ New worktree from main' }));
  await waitFor(() => expect(server.sent('POST', '/projects/1/worktrees')).toEqual([{}]));
  await waitFor(() => expect(server.sent('POST', '/projects/1/editor/attach')).toHaveLength(1));
  await screen.findByRole('button', { name: 'Commit to patrick-1' });

  // a typed base posts that base, trimmed; an empty field makes nothing; a refusal names the branch
  popover = await openPopover();
  const typed = within(popover).getByRole('textbox', { name: 'From another branch' });
  await user.type(typed, '{Enter}');
  server.failNext('POST', '/projects/1/worktrees', 409, {
    error: 'The base branch nope does not exist on GitHub.',
  });
  await user.type(typed, ' nope {Enter}');
  expect((await within(popover).findByRole('alert')).textContent).toContain(
    'The base branch nope does not exist on GitHub. Nothing was made.',
  );
  expect(server.sent('POST', '/projects/1/worktrees')).toEqual([{}, { base: 'nope' }]);

  // a base the hub's schema refuses: the reason in its issues names the branch
  server.failNext('POST', '/projects/1/worktrees', 400, {
    error: 'Invalid input',
    issues: [{ path: 'base', message: 'base must be a branch name, but "bad..name" is not one.' }],
  });
  await user.clear(typed);
  await user.type(typed, 'bad..name{Enter}');
  expect((await within(popover).findByRole('alert')).textContent).toContain('"bad..name"');

  // a dropped connection has no issues: it is worded, not thrown
  server.dropNext('POST', '/projects/1/worktrees');
  await user.clear(typed);
  await user.type(typed, 'release/1{Enter}');
  expect((await within(popover).findByRole('alert')).textContent).toContain(
    'The connection dropped before the hub answered',
  );

  await user.clear(typed);
  await user.type(typed, 'release/2');
  await user.click(within(popover).getByRole('button', { name: 'Create' }));
  await waitFor(() =>
    expect(server.sent('POST', '/projects/1/worktrees').at(-1)).toEqual({ base: 'release/2' }),
  );
});

// Medium tier (removing your worktree). Catches: a worktree that holds nothing kept nowhere else
// asking first, one that does being removed without the owner reading what is lost, and the
// loss token not being sent back.
test('Remove… removes a clean worktree of yours at once, and asks first when it holds work kept nowhere else', async () => {
  const server = fakeProjectsServer({
    secrets: { sessions },
    worktrees: [agent, mine, mineEarlier],
    changes: { 20: changes(20, ['client/state/delete.ts']), 21: changes(21, []) },
    lostWork: { 20: 'It holds 1 uncommitted file and 2 commits that are not on GitHub.' },
  });
  const user = userEvent.setup({ delay: null });
  const editor = await openEditor(server, user);
  await server.pushEditor(ready('launch-1', roots([agent, mine, mineEarlier])));
  await within(editor).findByTitle(/^VS Code: ai-hub/);

  await user.click(screen.getByRole('button', { name: /^Commit to/ }));
  await user.click(screen.getByRole('button', { name: 'Remove patrick-fix' }));
  await waitFor(() => expect(server.sent('DELETE', '/worktrees/21')).toEqual([{}]));
  expect(screen.queryByRole('alertdialog')).toBeNull();

  await user.click(screen.getByRole('button', { name: /^Commit to/ }));
  await user.click(screen.getByRole('button', { name: 'Remove patrick-shop' }));
  const dialog = await screen.findByRole('alertdialog', {
    name: 'Remove your worktree patrick-shop?',
  });
  expect(dialog.textContent).toContain('2 commits that are not on GitHub');
  expect(within(dialog).getByText('client/state/delete.ts')).toBeTruthy();
  await user.click(within(dialog).getByRole('button', { name: 'Remove worktree and its work' }));
  await waitFor(() =>
    expect(server.sent('DELETE', '/worktrees/20')).toEqual([
      {},
      { acknowledgeLostWork: true, lossToken: 'loss-20' },
    ]),
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

// Medium tier (the empty project). Catches: the section offering no way to make a first worktree.
test('a project with no worktree offers to make one of yours', async () => {
  const server = fakeProjectsServer({ secrets: { sessions }, worktrees: [] });
  const user = userEvent.setup({ delay: null });
  const editor = await openEditor(server, user);
  await user.click(
    await within(editor).findByRole('button', { name: 'New worktree from the default branch' }),
  );
  await waitFor(() => expect(server.sent('POST', '/projects/1/worktrees')).toEqual([{}]));
});

// last in the file: the fake clock leaves the page's timers unusable for the tests after it
const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    // a fetch's answer and the query's notices take a few turns of the event loop each
    for (let turn = 0; turn < 6; turn += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      jest.advanceTimersByTime(0);
    }
  });
};

// Medium tier (the restart's give-up). Catches: a restart that waits for ever with the spinner when
// VS Code never comes back, a give-up note before 30 s, and "Start VS Code again" not asking the hub
// to open it again.
test('a restart VS Code does not come back from says so after 30 s and offers to start it again', async () => {
  jest.useFakeTimers();
  try {
    const server = fakeProjectsServer({ secrets: { sessions }, worktrees: everyone });
    render(<ProjectsHarness transport={server.transport} entry="/projects/1/editor" />);
    await tick(0);
    // the fake's push settles on a timer, which a fake clock must be told to run
    const pushed = server.pushEditor(ready('launch-1', roots(everyone)));
    await tick(0);
    await pushed;
    fireEvent.click(await screen.findByRole('button', { name: 'Unlock executor’s worktree' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Unlock and restart' }));
    await tick(0);
    expect(screen.getByText(/^Restarting VS Code to unlock/)).toBeTruthy();
    expect(screen.getByText('Unlocking…')).toBeTruthy();

    await tick(29_000);
    expect(screen.queryByText('VS Code did not come back after the restart')).toBeNull();
    await tick(2_000);
    expect(screen.getByText('VS Code did not come back after the restart')).toBeTruthy();
    expect(screen.queryByText(/^Restarting VS Code to unlock/)).toBeNull();
    // nothing is in progress any more: the strip stops spinning too
    expect(screen.queryByText('Unlocking…')).toBeNull();

    const reopened = server.sent('POST', '/projects/1/editor').length;
    fireEvent.click(screen.getByRole('button', { name: 'Start VS Code again' }));
    await tick(0);
    expect(server.sent('POST', '/projects/1/editor').length).toBe(reopened + 1);
    expect(screen.getByText(/^Restarting VS Code to unlock/)).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});
