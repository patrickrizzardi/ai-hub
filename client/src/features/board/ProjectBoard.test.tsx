import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makePlan, makeTask } from './fixtures';
import { ProjectBoard } from './ProjectBoard';
import { BoardHarness, fakeBoardServer } from './testServer';

afterEach(cleanup);

// Bug: the project page's board shows another project's cards (read with no project, or taking a
// pushed card of another project), its banner counts another project's waits, or New card adds the
// card to no project or the wrong one. Tier: Medium (the embedded board's one flow, through the real
// component tree with the network mocked at the HTTP boundary).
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

  // this project's board only, one group at a time, with no project switch or scope control
  expect(await screen.findByText('Board schema')).toBeDefined();
  expect(server.requests.filter((request) => request.path.startsWith('/board'))).toEqual([
    { method: 'GET', path: '/board?project=1', body: undefined },
  ]);
  expect(screen.queryByText('Other project work')).toBeNull();
  expect(screen.getByText('1 waiting on you.')).toBeDefined();
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  expect(screen.queryByRole('radiogroup', { name: 'Board scope' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Plans' })).toBeNull();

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

  // a card opens as a sheet over the board
  await user.click(screen.getByText('Board schema'));
  const sheet = screen.getByRole('dialog', { name: 'Card' });
  expect(within(sheet).getByRole('button', { name: 'Board schema' })).toBeDefined();
  await user.click(within(sheet).getByRole('button', { name: 'Close the card' }));

  // New card asks for no project: the card is this project's
  await user.click(screen.getByRole('button', { name: 'New card' }));
  const form = screen.getByRole('dialog', { name: 'New card' });
  expect(within(form).queryByText('Project')).toBeNull();
  await user.click(within(form).getByRole('textbox'));
  await user.paste('Write the docs');
  await user.click(within(form).getByRole('button', { name: 'Add card' }));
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

// Bug: the plan strip silently missing after the board moved onto the project page, or counting
// cancelled cards toward a plan's total. Tier: Medium (the project board's plan progress, through the
// real component tree with the network mocked at the HTTP boundary).
test("a project's board shows each of its plans' done cards out of those not cancelled", async () => {
  const server = fakeBoardServer({
    plans: [
      makePlan(1, { title: 'Board backend', projectId: 1 }),
      makePlan(2, { title: 'Board frontend', projectId: 1 }),
      makePlan(3, { title: 'Other project plan', projectId: 2 }),
    ],
    tasks: [
      makeTask(1, { planId: 1, status: 'done', projectId: 1 }),
      makeTask(2, { planId: 1, status: 'done', projectId: 1 }),
      makeTask(3, { planId: 1, status: 'inProgress', projectId: 1 }),
      makeTask(4, { planId: 1, status: 'cancelled', projectId: 1 }),
      makeTask(5, { planId: 2, status: 'done', projectId: 1 }),
      makeTask(6, { planId: 2, status: 'backlog', projectId: 1 }),
      makeTask(7, { planId: 2, status: 'cancelled', projectId: 1 }),
      makeTask(8, { planId: 2, status: 'cancelled', projectId: 1 }),
      makeTask(9, { planId: null, status: 'done', projectId: 1 }),
      makeTask(10, { planId: 3, status: 'done', projectId: 2 }),
    ],
  });
  render(
    <BoardHarness
      transport={server.transport}
      path="/projects/1"
      element={<ProjectBoard projectId={1} />}
    />,
  );

  const strip = await screen.findByRole('group', { name: 'Plans' });
  expect(within(strip).getByRole('group', { name: 'Board backend' }).textContent).toContain(
    '2/3 done',
  );
  expect(within(strip).getByRole('group', { name: 'Board frontend' }).textContent).toContain(
    '1/2 done',
  );
  expect(within(strip).queryByRole('group', { name: 'Other project plan' })).toBeNull();
});
