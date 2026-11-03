import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project, Rule, Runbook } from '../library/api/types';
import { makeTask } from '../board/fixtures';
import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

const tab = (name: 'Board' | 'Library'): HTMLElement =>
  screen.getByRole('tab', { name: new RegExp(`^${name}`) });

const project = (id: number, name: string): Project => ({
  id,
  accountId: 1,
  name,
  description: '',
  githubUrl: null,
  workspacePath: `/workspaces/${name}`,
  status: 'ready',
  failure: null,
  createdAt: '2026-10-29T12:00:00.000Z',
  updatedAt: '2026-10-29T12:00:00.000Z',
});

/** A project item copied from a seeded global one, under a new id, name and project. */
const own = <Item extends Rule | Runbook>(
  from: Item | undefined,
  id: number,
  name: string,
  projectId: number,
): Item => {
  if (from === undefined) {
    throw new Error('The seed has no item to copy');
  }
  return { ...from, id, name, projectId, roleIds: [] };
};

// Medium tier (the right column's one flow). Catches: a Library tab that lists global items or
// another project's, or what agents get by role (the old per-agent reads); tab counts that count
// closed cards or another project's items; a New that creates a global item instead of one in this
// project (the POST without projectId, or with roles the server refuses); tabs and the phone switch
// falling out of step; and an empty project showing the last project's Library.
test("the Library tab lists only the project's own items, and New makes one in the project", async () => {
  const server = fakeProjectsServer({
    library: (library) => {
      library.projects.push(project(2, 'scratch'), project(3, 'docs'));
      library.rules.push(
        own(library.rules[1], 300, 'deploy-notes', 1),
        own(library.rules[1], 301, 'docs-style', 3),
      );
      library.runbooks.push(own(library.runbooks[0], 400, 'rotate-staging-credential', 1));
    },
    tasks: [
      makeTask(1, { title: 'Board schema', status: 'inProgress', projectId: 1 }),
      makeTask(2, { title: 'Shipped work', status: 'done', projectId: 1 }),
      makeTask(3, { title: 'Scratch work', status: 'backlog', projectId: 2 }),
    ],
  });
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);

  expect(await screen.findByText('Board schema')).toBeDefined();
  expect(tab('Board').textContent).toBe('Board1');
  // its one rule and one runbook; the global ones and docs' rule are not counted
  await waitFor(() => expect(tab('Library').textContent).toBe('Library2'));
  expect(server.sent('GET', '/agents/1')).toEqual([]);

  await user.click(tab('Library'));
  const rules = await screen.findByRole('list', { name: 'Rules' });
  expect(
    within(rules)
      .getAllByRole('button')
      .map((row) => row.textContent),
  ).toEqual([expect.stringContaining('deploy-notes')]);
  expect(within(rules).getByText('every turn · 3 agents')).toBeDefined();
  await user.click(within(rules).getByRole('button', { name: /deploy-notes/ }));
  expect(within(rules).getByText('3 agents in ai-hub get it')).toBeDefined();
  expect(within(rules).getByRole('link', { name: 'Open in Library →' }).getAttribute('href')).toBe(
    '/library?section=rules&id=300',
  );
  expect(screen.getByRole('link', { name: 'Library' }).getAttribute('href')).toBe(
    '/library?section=rules',
  );

  await user.click(screen.getByRole('radio', { name: /Runbooks/ }));
  const runbooks = screen.getByRole('list', { name: 'Runbooks' });
  expect(within(runbooks).getAllByRole('button')).toHaveLength(1);
  expect(within(runbooks).getByText('rotate-staging-credential')).toBeDefined();

  // the phone's switch and the column's tabs are one choice
  await user.click(screen.getByRole('button', { name: 'Board', pressed: false }));
  expect(tab('Board').getAttribute('aria-selected')).toBe('true');
  await user.click(screen.getByRole('button', { name: 'Library', pressed: false }));
  expect(tab('Library').getAttribute('aria-selected')).toBe('true');

  // a project with none: no rows from the last project, and a New of its own
  await user.click(
    within(screen.getByRole('list', { name: 'Projects' })).getByRole('link', { name: /scratch/ }),
  );
  expect(await screen.findByRole('heading', { name: 'No rules in scratch yet' })).toBeDefined();
  expect(screen.queryByRole('list', { name: 'Rules' })).toBeNull();
  expect(tab('Library').textContent).toBe('Library0');
  expect(screen.getByRole('link', { name: 'New rule' }).getAttribute('href')).toBe(
    '/library?section=rules&id=new&projectId=2',
  );

  // New opens the Library's own editor, already in the project, and the save says so
  await user.click(
    within(screen.getByRole('list', { name: 'Projects' })).getByRole('link', { name: /ai-hub/ }),
  );
  await user.click(await screen.findByRole('link', { name: 'New rule' }));
  const editor = await screen.findByRole('region', { name: 'Editor' });
  expect(within(editor).getByRole('combobox', { name: 'Project' }).textContent).toContain('ai-hub');
  expect(within(editor).queryByRole('combobox', { name: 'Roles' })).toBeNull();
  fireEvent.change(within(editor).getByLabelText('Name'), { target: { value: 'release-notes' } });
  fireEvent.change(within(editor).getByLabelText('Content'), { target: { value: '# Notes' } });
  await user.click(within(editor).getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(server.sent('POST', '/rules')).toHaveLength(1));
  expect(server.sent('POST', '/rules')[0]).toMatchObject({
    name: 'release-notes',
    projectId: 1,
    roleIds: [],
  });
  const list = await screen.findByRole('listbox', { name: 'Rules' });
  expect(await within(list).findByText('release-notes')).toBeDefined();
});
