import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

import type { Project } from '../library/api/types';
import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

const project = (id: number, name: string, pinPosition: number | null): Project => ({
  id,
  accountId: null,
  name,
  description: '',
  githubUrl: null,
  workspacePath: `/workspaces/${name}`,
  gitApprovals: { ...DEFAULT_GIT_APPROVALS },
  status: 'ready',
  failure: null,
  pinPosition,
  createdAt: '2026-10-29T12:00:00.000Z',
  updatedAt: '2026-10-29T12:00:00.000Z',
});

const seeded = (
  pins: ReadonlyArray<[number, string, number | null]>,
): ReturnType<typeof fakeProjectsServer> =>
  fakeProjectsServer({
    library: (library) => {
      library.projects = pins.map(([id, name, position]) => project(id, name, position));
    },
  });

const names = (list: HTMLElement): Array<string | undefined> =>
  within(list)
    .getAllByRole('link')
    .map((link) => link.querySelector('b')?.textContent ?? undefined);

const pinnedList = (): HTMLElement => screen.getByRole('list', { name: 'Pinned projects' });
const otherList = (): HTMLElement => screen.getByRole('list', { name: 'Other projects' });

test('Medium: pinned projects listed among the others, or a pin, move or unpin not saved as the whole ordered list', async () => {
  const server = seeded([
    [1, 'alpha', null],
    [2, 'beta', 1],
    [3, 'gamma', 0],
    [4, 'delta', null],
  ]);
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);

  await waitFor(() => expect(names(pinnedList())).toEqual(['gamma', 'beta']));
  expect(names(otherList())).toEqual(['alpha', 'delta']);

  await user.click(screen.getByRole('button', { name: 'Edit pins' }));
  await user.click(screen.getByRole('button', { name: 'Pin alpha' }));
  await waitFor(() => expect(names(pinnedList())).toEqual(['gamma', 'beta', 'alpha']));
  expect(server.sent('PUT', '/projects/pins')).toEqual([{ ids: [3, 2, 1] }]);
  expect(names(otherList())).toEqual(['delta']);

  await user.click(screen.getByRole('button', { name: 'Move alpha, 3 of 3' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move to top' }));
  await waitFor(() => expect(names(pinnedList())).toEqual(['alpha', 'gamma', 'beta']));
  expect(server.sent('PUT', '/projects/pins').at(-1)).toEqual({ ids: [1, 3, 2] });

  await user.click(screen.getByRole('button', { name: 'Pin gamma' }));
  await waitFor(() => expect(names(pinnedList())).toEqual(['alpha', 'beta']));
  expect(server.sent('PUT', '/projects/pins').at(-1)).toEqual({ ids: [1, 2] });
  expect(names(otherList())).toEqual(['delta', 'gamma']);
});

test('Medium: the optimistic pin order stays on screen after a failed save, with no way to try again', async () => {
  const server = seeded([
    [1, 'alpha', null],
    [2, 'beta', 0],
  ]);
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);
  await waitFor(() => expect(names(pinnedList())).toEqual(['beta']));

  await user.click(screen.getByRole('button', { name: 'Edit pins' }));
  server.dropNext('PUT', '/projects/pins');
  await user.click(screen.getByRole('button', { name: 'Pin alpha' }));

  const notice = await screen.findByRole('alert');
  expect(notice.textContent).toContain('didn’t save');
  await waitFor(() => expect(names(pinnedList())).toEqual(['beta']));

  await user.click(within(notice).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(names(pinnedList())).toEqual(['beta', 'alpha']));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('Medium: no way to start choosing pins on a first-use rail, or pin toggles left on after Done', async () => {
  const server = seeded([
    [1, 'alpha', null],
    [2, 'beta', null],
  ]);
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Choose pins' }));
  expect(screen.getByRole('button', { name: 'Pin alpha' })).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.queryByRole('button', { name: 'Pin alpha' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Choose pins' })).toBeTruthy();
});
