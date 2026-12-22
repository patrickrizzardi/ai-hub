import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { fakeSessionsServer } from '../sessions/testServer';
import { fakeProjectsServer, joinHubs, ProjectsHarness } from './testServer';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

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

// Medium tier (a destructive confirm; the server cascades without a push). Catches: a Remove
// that never says the project's own rules and runbooks go with it, counts another project's items
// or the global ones, or says "0 rules" for a project with none; and, after the delete, the
// Library lists still showing the cascaded items because nothing re-read them.
test('removing a project says how many of its own rules and runbooks go with it, and re-reads the lists', async () => {
  const server = fakeProjectsServer({
    library: (library) => {
      const failed = (id: number, name: string): Project => ({
        id,
        accountId: 1,
        name,
        description: '',
        githubUrl: `https://github.com/patrick/${name}`,
        workspacePath: `/workspaces/${name}`,
        gitApprovals: { ...DEFAULT_GIT_APPROVALS },
        status: 'failed',
        failure: 'Could not clone that repository.',
        createdAt: '2026-10-29T12:00:00.000Z',
        updatedAt: '2026-10-29T12:00:00.000Z',
      });
      library.projects.push(failed(2, 'broken'), failed(3, 'empty'));
      const [rule] = library.rules;
      const [runbook] = library.runbooks;
      if (rule === undefined || runbook === undefined) {
        throw new Error('The seed has no rule or runbook');
      }
      library.rules.push(
        { ...rule, id: 300, name: 'broken-one', projectId: 2, roleIds: [] },
        { ...rule, id: 301, name: 'broken-two', projectId: 2, roleIds: [] },
      );
      library.runbooks.push({ ...runbook, id: 400, name: 'broken-steps', projectId: 2 });
    },
  });
  const user = userEvent.setup({ delay: null });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });

  const removeFrom = async (name: string): Promise<HTMLElement> => {
    const item = row(name).closest('li');
    if (item === null) {
      throw new Error(`No rail row for ${name}`);
    }
    await user.click(within(item).getByRole('button', { name: 'Remove' }));
    return screen.findByRole('dialog', { name: `Remove ${name}?` });
  };

  let dialog = await removeFrom('empty');
  await waitFor(() => expect(server.sent('GET', '/runbooks?projectId=3')).toHaveLength(1));
  await waitFor(() => expect(dialog.textContent).not.toContain('Any rules and runbooks'));
  expect(dialog.textContent).not.toContain('deleted with it');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  dialog = await removeFrom('broken');
  await waitFor(() =>
    expect(dialog.textContent).toContain('Its 2 rules and 1 runbook are deleted with it.'),
  );
  expect(server.sent('GET', '/rules?projectId=2')).toHaveLength(1);
  const listReads = server.sent('GET', '/rules').length;
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('DELETE', '/projects/2')).toHaveLength(1);
  await waitFor(() => expect(server.sent('GET', '/rules').length).toBeGreaterThan(listReads));
});

const keptWorktree = {
  id: 31,
  projectId: 1,
  kind: 'agent' as const,
  sessionId: null,
  branch: 'agent/half-done',
  baseBranch: 'main',
  defaultBranch: 'main',
  path: '/worktrees/31',
  status: 'needsAttention' as const,
  attention: 'Its pull request was merged, but it still holds 2 uncommitted changes.',
  prNumber: 14,
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-01T09:00:00.000Z',
  mergedAt: null,
  removedAt: null,
};

// Medium tier (the Git section's flow). Catches: a switch that does not show the project's stored
// setting, a flip that sends more than the one switch (overwriting another flipped meanwhile) or is
// not swapped in from the hub's answer, a kept worktree of the project missing from the list or
// without what holds it and its pull request, and one the hub removes since still listed.
const withMergeGated = (library: { projects: Array<Project> }): void => {
  library.projects = library.projects.map((project) =>
    project.id === 1
      ? { ...project, gitApprovals: { ...project.gitApprovals, merge: 'gated' } }
      : project,
  );
};

test('the Git section flips one approval switch and lists the worktrees the hub kept', async () => {
  const server = fakeProjectsServer({ keptWorktrees: [keptWorktree], library: withMergeGated });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/git" />);

  const push = await screen.findByRole('switch', { name: /^Ask before a push/ });
  const merge = screen.getByRole('radiogroup', { name: /^When a merge into the base branch asks/ });
  const gated = within(merge).getByRole('radio', { name: /^Ask only for one-way doors/ });
  expect([push.getAttribute('aria-checked'), gated.getAttribute('aria-checked')]).toEqual([
    'false',
    'true',
  ]);
  await user.click(push);
  await waitFor(() => {
    expect(push.getAttribute('aria-checked')).toBe('true');
  });
  expect(server.sent('PUT', '/projects/1/git-approvals')).toEqual([{ push: true }]);
  expect(document.activeElement).toBe(push);

  await user.click(within(merge).getByRole('radio', { name: /^Always ask me/ }));
  await waitFor(() => {
    expect(
      within(merge)
        .getByRole('radio', { name: /^Always ask me/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });
  expect(server.sent('PUT', '/projects/1/git-approvals')).toEqual([
    { push: true },
    { merge: 'always' },
  ]);

  const kept = await screen.findByRole('list', { name: 'Worktrees kept in ai-hub' });
  expect(within(kept).getByText('agent/half-done')).toBeDefined();
  expect(within(kept).getByText(/still holds 2 uncommitted changes/)).toBeDefined();
  expect(within(kept).getByRole('link', { name: 'Pull request #14' }).getAttribute('href')).toBe(
    'https://github.com/patrick/ai-hub/pull/14',
  );

  await server.pushWorktree({
    ...keptWorktree,
    status: 'removed',
    attention: null,
    removedAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
  });
  expect(await screen.findByText(/None\. A worktree the hub would have removed/)).toBeDefined();
});

test('Medium: Never ask me saving without a confirm, or Cancel changing the setting, or the dialog dropping its checks-pass promise', async () => {
  const server = fakeProjectsServer({ library: withMergeGated });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/git" />);

  const merge = await screen.findByRole('radiogroup', {
    name: /^When a merge into the base branch asks/,
  });
  const choice = (name: RegExp): HTMLElement => within(merge).getByRole('radio', { name });

  await user.click(choice(/^Never ask me/));
  const dialog = await screen.findByRole('dialog', { name: 'Merge every PR without asking you?' });
  expect(
    within(dialog).getByText(
      /^With this on, the hub merges every pull request in this project as soon as its checks pass\. It never asks you, not even for one-way doors\.$/,
    ),
  ).toBeDefined();
  expect(server.sent('PUT', '/projects/1/git-approvals')).toEqual([]);

  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PUT', '/projects/1/git-approvals')).toEqual([]);
  expect(choice(/^Ask only for one-way doors/).getAttribute('aria-checked')).toBe('true');
  expect(choice(/^Never ask me/).getAttribute('aria-checked')).toBe('false');

  await user.click(choice(/^Never ask me/));
  const again = await screen.findByRole('dialog', { name: 'Merge every PR without asking you?' });
  await user.click(within(again).getByRole('button', { name: 'Never ask me' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PUT', '/projects/1/git-approvals')).toEqual([{ merge: 'never' }]);
  await waitFor(() => {
    expect(choice(/^Never ask me/).getAttribute('aria-checked')).toBe('true');
  });
});

// Medium tier (the /projects landing, HTTP). Catches: /projects redirecting on the project list
// alone, before the sessions have loaded, when every project reads quiet and the first rail row is
// the first by name, not the one a session is working in; the owner lands on an idle project.
test('/projects waits for the sessions, then opens the project a session is working in', async () => {
  const projects = fakeProjectsServer({
    library: (library) => {
      const [aiHub] = library.projects;
      if (aiHub !== undefined) {
        library.projects.push({ ...aiHub, id: 2, name: 'aardvark' });
      }
    },
  });
  const joined = joinHubs(projects, fakeSessionsServer());
  // the sessions answer only once the test lets them
  let releaseSessions: () => void = () => undefined;
  const sessionsHeld = new Promise<void>((resolve) => {
    releaseSessions = resolve;
  });
  render(
    <ProjectsHarness
      transport={{
        ...joined,
        fetch: async (input, init) => {
          if (new URL(input, 'http://localhost').pathname.endsWith('/sessions')) {
            await sessionsHeld;
          }
          return joined.fetch(input, init);
        },
      }}
    />,
  );

  // the projects are listed, the sessions are not in: no project is opened yet
  await screen.findByRole('link', { name: /aardvark/ });
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull();

  // the one session running is in ai-hub, which sorts after aardvark by name
  releaseSessions();
  await screen.findByRole('heading', { level: 1, name: 'ai-hub' });

  // the rail itself opens in Running order: the working project above the one before it by name
  const railNames = screen
    .getAllByRole('link')
    .map((link) => link.textContent)
    .filter((text) => /aardvark|ai-hub/.test(text));
  expect(railNames[0]).toContain('ai-hub');
  expect(railNames[1]).toContain('aardvark');
});
