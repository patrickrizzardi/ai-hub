import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

/** The rail's row for a project: its link, which carries the name and the state line. */
const row = (name: string): HTMLElement =>
  within(screen.getByRole('list', { name: 'Projects' })).getByRole('link', {
    name: new RegExp(name),
  });

const openNewProject = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await user.click(screen.getByRole('button', { name: 'New project' }));
  return screen.findByRole('dialog', { name: 'New project' });
};

/** Fills the dialog for a local project named `name`, ticking the agents whose names match. */
const fillLocal = async (
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: string,
  agents: ReadonlyArray<RegExp>,
): Promise<void> => {
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: name } });
  await user.click(within(dialog).getByRole('radio', { name: 'Local' }));
  for (const agent of agents) {
    await user.click(within(dialog).getByRole('checkbox', { name: agent }));
  }
};

const disabled = (element: HTMLElement): boolean => (element as HTMLButtonElement).disabled;

// Medium tier (the create flow). Catches: a GitHub project that is not sent with its address, that
// is not selected after it is created, or whose row stays 'Cloning…' when the hub pushes the
// finished clone; and a create that never reached the hub leaving the form silent or reading as
// refused, where it must say it is unconfirmed (names are not unique, so a blind retry duplicates).
test('a GitHub project is created, selected, shown cloning, and ready once the clone is pushed', async () => {
  const server = fakeProjectsServer();
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });
  const dialog = await openNewProject(user);

  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'docs-site' } });
  fireEvent.change(within(dialog).getByLabelText('Repository URL'), {
    target: { value: 'https://github.com/patrick/docs-site.git' },
  });
  server.dropNext('POST', '/projects');
  await user.click(within(dialog).getByRole('button', { name: 'Create' }));

  expect((await within(dialog).findByRole('alert')).textContent).toContain('not confirmed');
  expect(within(dialog).getByLabelText<HTMLInputElement>('Name').value).toBe('docs-site');

  await user.click(within(dialog).getByRole('button', { name: 'Create' }));

  await screen.findByRole('heading', { level: 1, name: 'docs-site' });
  expect(server.sent('POST', '/projects')).toEqual([
    { name: 'docs-site', description: '', githubUrl: 'https://github.com/patrick/docs-site' },
  ]);
  expect(row('docs-site').textContent).toContain('Cloning…');

  const id = Number(row('docs-site').getAttribute('href')?.split('/').at(-1));
  await server.pushProject(server.finishClone(id, 'ready'));

  await waitFor(() => expect(row('docs-site').textContent).toContain('Ready'));
  expect(server.sent('PUT', '/agents/bulk')).toEqual([]);
});

// Medium tier (the create flow's second request). Catches: a refused attach that loses the
// project, hides which agents were left out, or whose retry creates the project a second time; a
// create that can be cancelled while in flight (made on the hub, never selected or attached); a
// refusal lost when another project is created before it lands, or overwritten by that project's
// own; and the agents list not re-read after an attach (a link-only change keeps `updatedAt`).
test('an attach the hub refuses keeps the project, names the agents left out, and retries only the attach', async () => {
  const server = fakeProjectsServer();
  server.refuseNextBulk(409, 'executor is being edited in another tab');
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });

  let dialog = await openNewProject(user);
  await fillLocal(user, dialog, 'scratch', [/executor/, /recon/]);
  const create = server.holdNext('POST', '/projects');
  const firstAttach = server.holdNext('PUT', '/agents/bulk');
  await user.click(within(dialog).getByRole('button', { name: 'Create' }));
  await create.answered;

  for (const name of ['Cancel', 'Creating…', 'Close']) {
    expect(disabled(within(dialog).getByRole('button', { name }))).toBe(true);
  }
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog', { name: 'New project' })).toBe(dialog);
  create.release();
  await screen.findByRole('heading', { level: 1, name: 'scratch' });

  // a second project is created while the first one's refusal is still on its way
  await firstAttach.answered;
  server.refuseNextBulk(500, 'The hub could not save the agents');
  dialog = await openNewProject(user);
  await fillLocal(user, dialog, 'second', [/recon/]);
  await user.click(within(dialog).getByRole('button', { name: 'Create' }));
  await screen.findByRole('heading', { level: 1, name: 'second' });
  const second = await screen.findByText(/was not attached to it/);
  expect(second.textContent).toContain('recon');
  expect(second.textContent).toContain('not confirmed');
  firstAttach.release();

  await user.click(row('scratch'));
  await screen.findByRole('heading', { level: 1, name: 'scratch' });
  const notice = await screen.findByText(/were not attached to it/);
  expect(notice.textContent).toContain('executor and recon');
  expect(notice.textContent).toContain('executor is being edited in another tab');

  const listReads = server.sent('GET', '/agents').length;
  await user.click(screen.getByRole('button', { name: 'Try again' }));

  await waitFor(() => expect(screen.queryByText(/were not attached to it/)).toBeNull());
  await waitFor(() => expect(server.sent('GET', '/agents').length).toBeGreaterThan(listReads));
  const [scratch, other] = ['scratch', 'second'].map((name) =>
    Number(row(name).getAttribute('href')?.split('/').at(-1)),
  );
  const attach = (id: number | undefined, agentIds: Array<number>): unknown => ({
    agentIds,
    changes: { projects: { add: [id], remove: [] } },
  });
  expect(server.sent('PUT', '/agents/bulk')).toEqual([
    attach(scratch, [1, 2]),
    attach(other, [2]),
    attach(scratch, [1, 2]),
  ]);
  expect(server.sent('POST', '/projects')).toHaveLength(2);
});

// Medium tier (a response racing its own push; the fired parked trigger "a project's save
// response can land after its clone's 'failed' push"). Catches: the POST's late 'cloning' answer
// replacing the 'failed' row the hub pushed first, so the project reads as cloning until a reload.
test('a clone that fails before the create answers shows as failed, not cloning', async () => {
  const server = fakeProjectsServer();
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });
  const dialog = await openNewProject(user);

  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'broken' } });
  fireEvent.change(within(dialog).getByLabelText('Repository URL'), {
    target: { value: 'https://github.com/patrick/broken' },
  });
  const create = server.holdNext('POST', '/projects');
  await user.click(within(dialog).getByRole('button', { name: 'Create' }));
  const created = (await create.answered) as Project;
  await server.pushProject(
    server.finishClone(created.id, 'failed', 'Could not clone that repository.'),
  );
  create.release();

  // read as the project opens: a later GET /projects would heal the row and hide the race
  await screen.findByRole('heading', { level: 1, name: 'broken' });
  expect(row('broken').textContent).not.toContain('Cloning');
  expect(screen.getByRole('heading', { name: 'The clone failed' })).toBeTruthy();
});
