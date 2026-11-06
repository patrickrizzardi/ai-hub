import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project, Rule, Runbook } from '../library/api/types';
import { makeTask } from '../board/fixtures';
import { fakeProjectsServer, ProjectsHarness } from './testServer';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

afterEach(cleanup);

const tab = (name: 'Overview' | 'Library' | 'Credentials'): HTMLElement =>
  screen.getByRole('tab', { name: new RegExp(`^${name}`) });

const project = (id: number, name: string): Project => ({
  id,
  accountId: 1,
  name,
  description: '',
  githubUrl: null,
  workspacePath: `/workspaces/${name}`,
  gitApprovals: { ...DEFAULT_GIT_APPROVALS },
  status: 'ready',
  failure: null,
  createdAt: '2026-10-29T12:00:00.000Z',
  updatedAt: '2026-10-29T12:00:00.000Z',
});

/** Overview: the board alone in its column, with no tab strip of its own and a way to the Board. */
const expectOverviewBoard = async (): Promise<void> => {
  expect(await screen.findByText('Board schema')).toBeDefined();
  expect(tab('Overview').getAttribute('aria-selected')).toBe('true');
  const board = screen.getByRole('region', { name: 'ai-hub board' });
  expect(within(board).queryByRole('tablist')).toBeNull();
  expect(within(board).getByRole('link', { name: 'Open on Board' }).getAttribute('href')).toBe(
    '/board',
  );
};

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

/** Two other projects, and a rule and a runbook of ai-hub's own, with ai-hub's open and closed cards. */
const projectSeed = (): Parameters<typeof fakeProjectsServer>[0] => ({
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

// Medium tier (the project page's Overview). Catches: the Overview's board column growing back a tab
// strip or losing its way to the whole Board; a Library count that counts global items or another
// project's; the old per-agent reads coming back; and the phone's Org / Board switch not switching.
test("the Overview shows the project's board alone, counts only its own library items, and the phone switch works", async () => {
  const server = fakeProjectsServer(projectSeed());
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);

  await expectOverviewBoard();
  // its one rule and one runbook; the global ones and docs' rule are not counted
  await waitFor(() => expect(tab('Library').textContent).toBe('Library2'));
  expect(server.sent('GET', '/agents/1')).toEqual([]);

  // the phone's switch inside Overview picks the org flow or the board
  await user.click(screen.getByRole('button', { name: 'Board', pressed: false }));
  expect(screen.getByRole('button', { name: 'Org', pressed: false })).toBeDefined();
});

// Medium tier (the project page's Library section). Catches: a Library section that lists global
// items or another project's, or what agents get by role; a section lost when another project is
// picked in the rail; and an empty project showing the last project's Library.
test("the Library section lists only the project's own items", async () => {
  const server = fakeProjectsServer(projectSeed());
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/library" />);

  const rules = await screen.findByRole('list', { name: 'Rules' });
  expect(tab('Library').getAttribute('aria-selected')).toBe('true');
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

  // a project with none, picked in the rail: still its Library, no rows from the last project, and
  // a New of its own
  await user.click(
    within(screen.getByRole('list', { name: 'Projects' })).getByRole('link', { name: /scratch/ }),
  );
  expect(tab('Library').getAttribute('aria-selected')).toBe('true');
  expect(await screen.findByRole('heading', { name: 'No rules in scratch yet' })).toBeDefined();
  expect(screen.queryByRole('list', { name: 'Rules' })).toBeNull();
  expect(tab('Library').textContent).toBe('Library0');
  expect(screen.getByRole('link', { name: 'New rule' }).getAttribute('href')).toBe(
    '/library?section=rules&id=new&projectId=2',
  );
});

// Medium tier (New from a project's Library). Catches: a New that creates a global item instead of
// one in this project (the POST without projectId, or with roles the server refuses).
test('New in the Library section makes a rule in the project', async () => {
  const server = fakeProjectsServer(projectSeed());
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/library" />);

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
