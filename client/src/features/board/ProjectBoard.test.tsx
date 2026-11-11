import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makeTask } from './fixtures';
import { ProjectBoard } from './ProjectBoard';
import { BoardHarness, fakeBoardServer } from './testServer';

afterEach(cleanup);

// Bug: the project page's board shows another project's cards (read with no project, or taking a
// pushed card of another project), its banner counts another project's waits, a card opens nowhere,
// or New card adds the card to no project or the wrong one. Tier: Medium (the embedded board's one
// flow, through the real component tree with the network mocked at the HTTP boundary).
test("a project's board holds that project's cards only, live, and New card adds to it", async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeBoardServer({
    tasks: [
      makeTask(1, { title: 'Board schema', status: 'inProgress', projectId: 1 }),
      makeTask(2, {
        title: 'Order the GPU fan',
        status: 'blocked',
        blockedBy: 'patrick',
        blockedReason: 'Order the quiet fan for $34?',
        projectId: 1,
      }),
      makeTask(3, { title: 'Other project work', status: 'inProgress', projectId: 2 }),
      makeTask(4, {
        title: 'Other project wait',
        status: 'blocked',
        blockedBy: 'patrick',
        blockedReason: 'Not this project',
        projectId: 2,
      }),
    ],
  });
  render(
    <BoardHarness
      transport={server.transport}
      path="/projects/1"
      element={<ProjectBoard projectId={1} />}
    />,
  );

  // this project's board only, with no project switch or scope control
  expect(await screen.findByText('Board schema')).toBeDefined();
  expect(server.requests.filter((request) => request.path.startsWith('/board'))).toEqual([
    { method: 'GET', path: '/board?project=1', body: undefined },
  ]);
  expect(screen.queryByText('Other project work')).toBeNull();
  expect(screen.getByText('1 waiting on you.')).toBeDefined();
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  expect(screen.queryByRole('radiogroup', { name: 'Board scope' })).toBeNull();

  // a push for another project's card stays off this board; one for this project's lands on it
  await server.push({
    type: 'rowUpdated',
    kind: 'task',
    row: server.agentWrites(3, { title: 'Pushed elsewhere' }),
  });
  await server.push({
    type: 'rowUpdated',
    kind: 'task',
    row: makeTask(9, { title: 'Pushed here', status: 'inProgress', projectId: 1 }),
  });
  expect(screen.getByText('Pushed here')).toBeDefined();
  expect(screen.queryByText('Pushed elsewhere')).toBeNull();

  // a card opens in a drawer over the board
  await user.click(screen.getByText('Board schema'));
  const drawer = screen.getByRole('dialog', { name: 'Card' });
  expect(within(drawer).getByRole('button', { name: 'Board schema' })).toBeDefined();
  await user.click(within(drawer).getByRole('button', { name: 'Close the card' }));
  expect(screen.queryByRole('dialog', { name: 'Card' })).toBeNull();

  // New card asks for no project: the card is this project's
  await user.click(screen.getByRole('button', { name: 'New card in Backlog' }));
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  await user.click(screen.getByRole('textbox', { name: 'Card title' }));
  await user.paste('Write the docs');
  await user.keyboard('{Enter}');
  expect(
    await within(await screen.findByRole('dialog', { name: 'Card' })).findByRole('button', {
      name: 'Write the docs',
    }),
  ).toBeDefined();
  expect(server.sent('POST', '/tasks')).toEqual({
    title: 'Write the docs',
    status: 'backlog',
    projectId: 1,
  });
});
