import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { WorktreePublishView, WorktreeView } from '@shared/validation/Worktree';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';

afterEach(cleanup);

const stamp = '2026-11-30T12:00:00.000Z';

const ownWorktree: WorktreeView = {
  id: 9,
  projectId: 1,
  kind: 'owner',
  sessionId: null,
  branch: 'patrick/fix-cart',
  baseBranch: 'dev',
  defaultBranch: 'main',
  path: '/worktrees/9',
  status: 'active',
  attention: null,
  prNumber: null,
  createdAt: stamp,
  updatedAt: stamp,
  mergedAt: null,
  removedAt: null,
};

const standing = (over: Partial<WorktreePublishView>): WorktreePublishView => ({
  worktreeId: 9,
  branch: 'patrick/fix-cart',
  baseBranch: 'dev',
  github: true,
  head: 'abc',
  unpushed: 2,
  onGithub: false,
  latestSubject: 'fix(cart): keep the coupon when the cart reloads',
  pullRequest: null,
  ...over,
});

const openEditor = async (
  server: ReturnType<typeof fakeProjectsServer>,
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> => {
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  const tabs = await screen.findByRole('tablist', { name: 'ai-hub sections' });
  await user.click(within(tabs).getByRole('tab', { name: /^Editor/ }));
};

// Medium tier (the Editor's publish flow, the exit test of card #520). Catches: the count of commits
// not on GitHub missing, Push not posting or its refusal not shown in the hub's words with Dismiss,
// focus dropping to the page when Open PR… goes away, the pushed state not showing without a reload, Open PR… not offered once pushed, the dialog not
// prefilled from the latest commit or not sending title, base and description, and the pull
// request's link missing afterwards.
test('the owner sees what is not on GitHub, pushes it, opens a pull request and gets its link', async () => {
  const server = fakeProjectsServer({
    worktrees: [ownWorktree],
    publish: { 9: standing({}) },
  });
  const user = userEvent.setup({ delay: null });
  await openEditor(server, user);

  expect((await screen.findByText('2 commits')).textContent).toBe('2 commits');
  expect(screen.getByText(/not on GitHub/)).toBeTruthy();

  server.failNext('POST', '/worktrees/9/push', 409, {
    error:
      'GitHub refused the push of patrick/fix-cart: the branch on GitHub has commits yours lacks. Nothing was pushed; the hub never force-pushes.',
  });
  await user.click(screen.getByRole('button', { name: 'Push' }));
  expect((await screen.findByRole('alert')).textContent).toContain('the hub never force-pushes');
  expect(screen.getByText('2 commits')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('alert')).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Push' }));
  await screen.findByText(/On GitHub · no pull request/);
  expect(server.sent('POST', '/worktrees/9/push')).toHaveLength(2);

  await user.click(screen.getByRole('button', { name: 'Open PR…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Open a pull request' });
  const title = within(dialog).getByRole('textbox', { name: 'Title' });
  expect((title as HTMLInputElement).value).toBe(
    'fix(cart): keep the coupon when the cart reloads',
  );
  expect(within(dialog).getByRole('combobox', { name: 'Into' }).textContent).toContain('dev');
  await user.type(within(dialog).getByRole('textbox', { name: 'Description' }), 'Keeps it.');
  await user.click(within(dialog).getByRole('button', { name: 'Open PR' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const link = await screen.findByRole('link', { name: 'PR #612 ↗' });
  expect(link.getAttribute('href')).toBe('https://github.test/pull/612');
  // Open PR… left with the pull request, so the dialog returned focus to the group's status line
  expect(document.activeElement).toBe(link.closest('[role="status"]'));
  expect(screen.queryByRole('button', { name: 'Open PR…' })).toBeNull();
  expect(server.sent('POST', '/worktrees/9/pull-request')).toEqual([
    {
      title: 'fix(cart): keep the coupon when the cart reloads',
      base: 'dev',
      body: 'Keeps it.',
    },
  ]);
});

// Medium tier. Catches: a git group shown where the hub says the project has no GitHub repository,
// which would offer a push the hub refuses.
test('a project with no GitHub repository shows no git group', async () => {
  const server = fakeProjectsServer({
    worktrees: [ownWorktree],
    publish: { 9: standing({ github: false, unpushed: 3 }) },
  });
  const user = userEvent.setup({ delay: null });
  await openEditor(server, user);

  await waitFor(() => expect(server.sent('GET', '/worktrees/9/publish').length).toBeGreaterThan(0));
  expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
  expect(screen.queryByText(/not on GitHub/)).toBeNull();
});

// Medium tier (keyboard use of the git group). Catches: focus falling to the page when Push goes
// away because the push left nothing to do on a branch that already has a pull request.
test('focus stays in the git group when a push removes the Push button', async () => {
  const server = fakeProjectsServer({
    worktrees: [ownWorktree],
    publish: {
      9: standing({
        unpushed: 1,
        pullRequest: { number: 612, url: 'https://github.test/pull/612' },
      }),
    },
  });
  const user = userEvent.setup({ delay: null });
  await openEditor(server, user);

  const push = await screen.findByRole('button', { name: 'Push' });
  push.focus();
  await user.keyboard('{Enter}');

  const link = await screen.findByRole('link', { name: 'PR #612 ↗' });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Push' })).toBeNull());
  expect(document.activeElement).toBe(link.closest('[role="status"]'));
});

test('Medium: a commit made outside the hub reaches the git group from the worktreePublish push, and a reconnect reads the standing again (card #3828)', async () => {
  const server = fakeProjectsServer({
    worktrees: [ownWorktree],
    publish: { 9: standing({}) },
  });
  const user = userEvent.setup({ delay: null });
  await openEditor(server, user);
  await server.openSockets();
  await screen.findByText('2 commits');
  const readsBeforePush = server.sent('GET', '/worktrees/9/publish').length;

  await server.pushFrame({
    type: 'rowUpdated',
    kind: 'worktreePublish',
    row: standing({
      unpushed: 0,
      onGithub: true,
      pullRequest: { number: 612, url: 'https://github.test/pull/612' },
    }),
  });
  const link = await screen.findByRole('link', { name: 'PR #612 ↗' });
  expect(link.getAttribute('href')).toBe('https://github.test/pull/612');
  expect(screen.queryByText('2 commits')).toBeNull();
  expect(server.sent('GET', '/worktrees/9/publish')).toHaveLength(readsBeforePush);

  await server.closeSockets();
  await server.openSockets();
  await waitFor(() =>
    expect(server.sent('GET', '/worktrees/9/publish').length).toBeGreaterThan(readsBeforePush),
  );
});
