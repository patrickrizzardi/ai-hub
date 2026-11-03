import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makeTask } from '../board/fixtures';
import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

const tab = (name: 'Board' | 'Library'): HTMLElement =>
  screen.getByRole('tab', { name: new RegExp(`^${name}`) });

// Medium tier (the right column's one flow). Catches: a Library tab that lists what no agent of
// the project gets, misses an item a role brings in, names the wrong agents or links to the wrong
// editor; tab counts that count closed cards or another project's; tabs and the phone switch
// falling out of step; and a project with no agents showing the last project's Library instead of
// how to attach one.
test("the right column shows the project's board and what its agents get, and an agentless project says how to attach some", async () => {
  const server = fakeProjectsServer({
    library: (library) => {
      const recon = library.agents.find((agent) => agent.name === 'recon');
      if (recon !== undefined) {
        recon.runbookIds = [200];
      }
      library.projects.push({
        id: 2,
        accountId: 1,
        name: 'scratch',
        description: '',
        githubUrl: null,
        workspacePath: '/workspaces/scratch',
        status: 'ready',
        failure: null,
        createdAt: '2026-10-29T12:00:00.000Z',
        updatedAt: '2026-10-29T12:00:00.000Z',
      });
    },
    tasks: [
      makeTask(1, { title: 'Board schema', status: 'inProgress', projectId: 1 }),
      makeTask(2, { title: 'Shipped work', status: 'done', projectId: 1 }),
      makeTask(3, { title: 'Scratch work', status: 'backlog', projectId: 2 }),
    ],
  });
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);

  // the board opens first, with this project's open cards counted
  expect(await screen.findByText('Board schema')).toBeDefined();
  expect(tab('Board').getAttribute('aria-selected')).toBe('true');
  expect(tab('Board').textContent).toBe('Board1');
  // executor's rule by hand, planner's through its role, recon's runbook: three items
  await waitFor(() => expect(tab('Library').textContent).toBe('Library3'));

  await user.click(tab('Library'));
  const rules = await screen.findByRole('list', { name: 'Rules' });
  expect(within(rules).getAllByRole('button')).toHaveLength(2);
  expect(within(rules).getByText('every turn · 1 agent')).toBeDefined();
  expect(within(rules).getByText('**/*.test.ts · 1 agent')).toBeDefined();
  await user.click(within(rules).getByRole('button', { name: /testing/ }));
  expect(within(rules).getByText('planner gets it in ai-hub')).toBeDefined();
  expect(within(rules).getByRole('link', { name: 'Open in Library →' }).getAttribute('href')).toBe(
    '/library?section=rules&id=100',
  );

  await user.click(screen.getByRole('radio', { name: /Runbooks/ }));
  const runbooks = screen.getByRole('list', { name: 'Runbooks' });
  await user.click(within(runbooks).getByRole('button', { name: /release-checklist/ }));
  expect(within(runbooks).getByText('recon gets it in ai-hub')).toBeDefined();

  // the phone's switch and the column's tabs are one choice
  await user.click(screen.getByRole('button', { name: 'Board', pressed: false }));
  expect(tab('Board').getAttribute('aria-selected')).toBe('true');
  await user.click(screen.getByRole('button', { name: 'Library', pressed: false }));
  expect(tab('Library').getAttribute('aria-selected')).toBe('true');

  // a project with no agents: no Library from the last project, a note on how to attach one
  await user.click(
    within(screen.getByRole('list', { name: 'Projects' })).getByRole('link', { name: /scratch/ }),
  );
  expect(await screen.findByRole('heading', { name: 'No agents in scratch yet' })).toBeDefined();
  expect(screen.queryByRole('list', { name: 'Runbooks' })).toBeNull();
  expect(tab('Library').textContent).toBe('Library0');
  expect(tab('Board').textContent).toBe('Board1');
});
