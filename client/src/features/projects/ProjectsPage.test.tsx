import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

/** The rail's row for a project: its link, which carries the name and the state line. */
const row = (name: string): HTMLElement =>
  within(screen.getByRole('list', { name: 'Projects' })).getByRole('link', {
    name: new RegExp(name),
  });

const openNewProject = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });
  await user.click(screen.getByRole('button', { name: 'New project' }));
  return screen.findByRole('dialog', { name: 'New project' });
};

// Medium tier (the create flow). Catches: a GitHub project that is not sent with its address, that
// is not selected after it is created, or whose row stays 'Cloning…' when the hub pushes the
// finished clone.
test('a GitHub project is created, selected, shown cloning, and ready once the clone is pushed', async () => {
  const server = fakeProjectsServer();
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  const dialog = await openNewProject(user);

  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'docs-site' } });
  fireEvent.change(within(dialog).getByLabelText('Repository URL'), {
    target: { value: 'https://github.com/patrick/docs-site.git' },
  });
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
// project, hides which agents were left out, or whose retry creates the project a second time.
test('an attach the hub refuses keeps the project, names the agents left out, and retries only the attach', async () => {
  const server = fakeProjectsServer();
  server.refuseNextBulk(500, 'The hub could not save the agents');
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  const dialog = await openNewProject(user);

  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'scratch' } });
  await user.click(within(dialog).getByRole('radio', { name: 'Local' }));
  await user.click(within(dialog).getByRole('checkbox', { name: /executor/ }));
  await user.click(within(dialog).getByRole('checkbox', { name: /recon/ }));
  await user.click(within(dialog).getByRole('button', { name: 'Create' }));

  await screen.findByRole('heading', { level: 1, name: 'scratch' });
  const notice = await screen.findByText(/were not attached to it/);
  expect(notice.textContent).toContain('executor and recon');
  expect(notice.textContent).toContain('The hub could not save the agents');

  await user.click(screen.getByRole('button', { name: 'Try again' }));

  await waitFor(() => expect(screen.queryByText(/were not attached to it/)).toBeNull());
  const id = Number(row('scratch').getAttribute('href')?.split('/').at(-1));
  const attach = { agentIds: [1, 2], changes: { projects: { add: [id], remove: [] } } };
  expect(server.sent('PUT', '/agents/bulk')).toEqual([attach, attach]);
  expect(server.sent('POST', '/projects')).toHaveLength(1);
});
