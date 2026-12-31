import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project, Rule, Runbook } from '../library/api/types';
import { fakeProjectsServer, ProjectsHarness } from './testServer';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

afterEach(cleanup);

const tab = (name: 'Library'): HTMLElement =>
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
  pinPosition: null,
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

/** Two other projects, and a rule and a runbook of ai-hub's own. */
const projectSeed = (): Parameters<typeof fakeProjectsServer>[0] => ({
  library: (library) => {
    library.projects.push(project(2, 'scratch'), project(3, 'docs'));
    library.rules.push(
      own(library.rules[1], 300, 'deploy-notes', 1),
      own(library.rules[1], 301, 'docs-style', 3),
    );
    library.runbooks.push(own(library.runbooks[0], 400, 'rotate-staging-credential', 1));
  },
});

// Medium tier (the project page's Library section). Catches: a Library section or tab count that
// lists or counts global items or another project's, or the old per-agent reads coming back; what
// agents get by role; a section lost when another project is picked in the rail; and an empty
// project showing the last project's Library.
test("the Library section lists only the project's own items", async () => {
  const server = fakeProjectsServer(projectSeed());
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/library" />);

  const rules = await screen.findByRole('list', { name: 'Rules' });
  expect(tab('Library').getAttribute('aria-selected')).toBe('true');
  // its one rule and one runbook; the global ones and docs' rule are not counted
  await waitFor(() => expect(tab('Library').textContent).toBe('Library2'));
  expect(server.sent('GET', '/agents/1')).toEqual([]);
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
    within(screen.getByRole('region', { name: 'Projects' })).getByRole('link', { name: /scratch/ }),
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

// Medium tier (the project rules page). Catches: a rules page that does not tell the owner project
// rules sync with the repo's .claude/rules folder (so a rules-sync pull request, or a conflict card
// in the Inbox, comes as a surprise), on the list or on a project with no rules yet; and the text
// leaking onto the runbooks list.
test('the project rules page says rules sync with the repo, and the runbooks list does not', async () => {
  const server = fakeProjectsServer(projectSeed());
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/library" />);

  const note = await screen.findByText(
    /Project rules also sync with the repo's \.claude\/rules folder/,
  );
  expect(note.textContent).toContain('one rules-sync pull request');
  expect(note.textContent).toContain('a merge request when the project has no GitHub repository');
  expect(note.textContent).toContain('rules added there show up here');
  expect(note.textContent).toContain('a conflict card appears in your Inbox');

  await user.click(screen.getByRole('radio', { name: /Runbooks/ }));
  await screen.findByRole('list', { name: 'Runbooks' });
  expect(screen.queryByText(/\.claude\/rules/)).toBeNull();

  await user.click(
    within(screen.getByRole('region', { name: 'Projects' })).getByRole('link', { name: /scratch/ }),
  );
  await user.click(await screen.findByRole('radio', { name: /Rules/ }));
  expect(await screen.findByRole('heading', { name: 'No rules in scratch yet' })).toBeDefined();
  expect(
    screen.getByText(
      /It is also written to the repo's \.claude\/rules folder, and rules already there are imported/,
    ),
  ).toBeDefined();
});
