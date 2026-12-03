import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { OrgGroup, OrgSeat } from '../org/api/types';
import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

const stamp = '2026-01-01T00:00:00.000Z';
const group = (id: number, name: string): OrgGroup => ({
  id,
  name,
  projectIds: [],
  createdAt: stamp,
  updatedAt: stamp,
});
const seat = (id: number, agentId: number, groupId: number | null): OrgSeat => ({
  id,
  agentId,
  maxRunning: null,
  x: null,
  y: null,
  groupId,
  createdAt: stamp,
  updatedAt: stamp,
});

/** Engineering holds executor (1) and recon (2); planner (3) is in no group. */
const engineeringServer = (): ReturnType<typeof fakeProjectsServer> =>
  fakeProjectsServer({
    org: { groups: [group(5, 'Engineering')], seats: [seat(1, 1, 5), seat(2, 2, 5)] },
  });

const openDialog = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });
  await user.click(screen.getByRole('button', { name: 'New project' }));
  const dialog = await screen.findByRole('dialog', { name: 'New project' });
  await within(dialog).findByRole('checkbox', { name: 'Link Engineering' });
  return dialog;
};

const createLocal = async (
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: string,
): Promise<void> => {
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: name } });
  await user.click(within(dialog).getByRole('radio', { name: 'Local' }));
  await user.click(within(dialog).getByRole('button', { name: 'Create' }));
};

// Medium tier (authorization: who may launch in the project). Catches: a group box that does not
// link its group, members left clickable under a linked group (the click would stack a direct link
// the group already gives), an agent ticked directly losing that tick while its group is linked
// (unlinking would then drop its project), and a create that never sends the group link.
test('linking a group locks its members, keeps a direct tick under the lock, and is sent with the create', async () => {
  const server = engineeringServer();
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  const dialog = await openDialog(user);

  await user.click(within(dialog).getByRole('button', { name: 'Expand Engineering' }));
  await user.click(within(dialog).getByRole('checkbox', { name: /recon/ }));
  const groupBox = within(dialog).getByRole('checkbox', { name: 'Link Engineering' });
  expect(groupBox.getAttribute('aria-checked')).toBe('mixed');

  await user.click(groupBox);
  expect(groupBox.getAttribute('aria-checked')).toBe('true');
  const locked = within(dialog).getByRole('checkbox', { name: 'recon, via Engineering' });
  expect(locked.getAttribute('aria-disabled')).toBe('true');
  expect(within(dialog).getByRole('checkbox', { name: 'executor, via Engineering' })).toBeTruthy();
  expect(within(dialog).getAllByText('also direct')).toHaveLength(1);
  await user.click(locked);
  expect(locked.getAttribute('aria-checked')).toBe('true');
  expect(
    within(dialog).getByText(
      (_content, element) =>
        element?.tagName === 'P' &&
        element.textContent ===
          'Engineering linked · 1 ticked directly · 2 agents get this project',
    ),
  ).toBeTruthy();

  // unlinking brings back the live box, still ticked: the direct link was never lost
  await user.click(groupBox);
  expect(within(dialog).getByRole('checkbox', { name: /recon/ }).getAttribute('aria-checked')).toBe(
    'true',
  );
  await user.click(groupBox);

  await createLocal(user, dialog, 'scratch');
  await screen.findByRole('heading', { level: 1, name: 'scratch' });
  await waitFor(() => expect(server.sent('PUT', '/org/groups/projects')).toHaveLength(1));
  // the fake hub numbers the one project it is seeded with 1, so the new one is 2
  const newId = 2;
  expect(server.sent('PUT', '/org/groups/projects')).toEqual([
    { groupIds: [5], changes: { projects: { add: [newId], remove: [] } } },
  ]);
  expect(server.sent('PUT', '/agents/bulk')).toEqual([
    { agentIds: [2], changes: { projects: { add: [newId], remove: [] } } },
  ]);
});

// Medium tier. Catches: a refused group link that is reported as the agents being left out, or whose
// retry sends the agents' attach (already done) again instead of only the group's.
test('a refused group link names the group and the retry sends only the group link', async () => {
  const server = engineeringServer();
  server.failNext('PUT', '/org/groups/projects', 409, {
    error: 'the chart is being edited elsewhere',
  });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  const dialog = await openDialog(user);

  await user.click(within(dialog).getByRole('checkbox', { name: 'Link Engineering' }));
  await user.click(within(dialog).getByRole('checkbox', { name: /planner/ }));
  await createLocal(user, dialog, 'scratch');

  const notice = await screen.findByText(/was not attached to it/);
  expect(notice.textContent).toContain('Engineering');
  expect(notice.textContent).not.toContain('planner');
  expect(notice.textContent).toContain('the chart is being edited elsewhere');

  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText(/was not attached to it/)).toBeNull());
  expect(server.sent('PUT', '/org/groups/projects')).toHaveLength(2);
  expect(server.sent('PUT', '/agents/bulk')).toHaveLength(1);
});
