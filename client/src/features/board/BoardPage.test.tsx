import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { TaskView } from '@shared/validation/Board';

import { makeTask, makeTodo } from './fixtures';
import type { BoardServer } from './testServer';
import { BoardHarness, fakeBoardServer } from './testServer';

afterEach(cleanup);

const executor = { id: 1, name: 'executor' };
const recon = { id: 2, name: 'recon' };

const seeded = (extra: ReadonlyArray<TaskView> = []): BoardServer =>
  fakeBoardServer({
    tasks: [
      ...extra,
      makeTask(1, {
        title: 'Board schema',
        status: 'inProgress',
        assignedAgentId: 1,
        assignedAgent: executor,
        notes: '## Approach\nRoutes follow the contract.',
        links: ['docs/contracts/tasks.md', 'https://example.com/spec'],
      }),
      makeTask(2, {
        title: 'REST routes',
        status: 'queued',
        assignedAgentId: 1,
        assignedAgent: executor,
        dependsOn: [1],
      }),
      makeTask(3, {
        title: 'Order the GPU fan',
        status: 'blocked',
        blockedBy: 'patrick',
        blockedReason: 'Order the quiet fan for $34?',
        assignedAgentId: 2,
        assignedAgent: recon,
      }),
    ],
    todos: [makeTodo(10, 1, { text: 'Read the contract', done: true }), makeTodo(11, 1)],
  });

const column = (name: string): HTMLElement => screen.getByRole('region', { name });
const dragTo = (card: Element | null, status: string): void => {
  const dataTransfer = { setData: (): void => undefined, effectAllowed: '' };
  if (card === null) {
    throw new Error('There is no card to drag');
  }
  fireEvent.dragStart(card, { dataTransfer });
  // the targets exist only while a card is in hand
  const zone = document.querySelector(`[data-drop="${status}"]`);
  if (zone === null) {
    throw new Error(`No drop target for ${status}`);
  }
  fireEvent.drop(zone, { dataTransfer });
};

// Bug: a card is created in the wrong place (the wrong column, or no project), or a drag does not
// move it, or moves it without the hub's say. Tier: Medium (the board's create and drag, through
// the real component tree with the network mocked at the HTTP boundary).
test('create a card in Backlog and drag it to Queued', async () => {
  const user = userEvent.setup();
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);

  // the board for the first project, and the card waiting on Patrick is called out
  expect(await screen.findByRole('link', { name: 'Board' })).toBeDefined();
  await screen.findByRole('region', { name: 'Doing' });
  expect(await within(column('Doing')).findByText('Board schema')).toBeDefined();
  expect(screen.getByText('1 waiting on you.')).toBeDefined();
  expect(server.requests.find((request) => request.path === '/board?project=1')).toBeDefined();
  // live steps on the working card
  expect(within(column('Doing')).getByText('1/2 steps')).toBeDefined();

  // create: the plus on Backlog adds a card in place and opens it
  await user.click(screen.getByRole('button', { name: 'New card in Backlog' }));
  await user.click(screen.getByRole('textbox', { name: 'Card title' }));
  await user.paste('Write the docs');
  await user.keyboard('{Enter}');
  expect(await within(column('Backlog')).findByText('Write the docs')).toBeDefined();
  expect(server.sent('POST', '/tasks')).toEqual({
    title: 'Write the docs',
    status: 'backlog',
    projectId: 1,
  });
  const panel = screen.getByRole('complementary', { name: 'Card' });
  expect(await within(panel).findByRole('button', { name: 'Write the docs' })).toBeDefined();

  // drag: onto Queued, one target per status while a card is in hand
  dragTo(within(column('Backlog')).getByText('Write the docs').closest('[data-card]'), 'queued');
  expect(await within(column('Queued')).findByText('Write the docs')).toBeDefined();
  expect(server.sent('POST', '/tasks/4/move')).toEqual({ version: 1, to: 'queued' });
});

// Bug: a start is let through while a dependency is open, or refused with no reason and no way to
// fix it. Tier: Medium (the refused start, which every agent's accept also meets).
test('a start is refused while a dependency is open, and the refusal says which card and how to fix it', async () => {
  const user = userEvent.setup();
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await user.click(
    await within(await screen.findByRole('region', { name: 'Queued' })).findByText('REST routes'),
  );
  const panel = screen.getByRole('complementary', { name: 'Card' });

  await user.click(await within(panel).findByRole('button', { name: 'Start' }));
  const refusal = await within(panel).findByRole('alert');
  expect(refusal.textContent).toContain("#2 can't go to In progress yet.");
  expect(refusal.textContent).toContain('#1 (In progress)');
  expect(within(column('Queued')).getByText('REST routes')).toBeDefined();
  await user.click(within(refusal).getByRole('button', { name: 'Edit dependencies' }));
  expect(within(panel).getByRole('combobox', { name: 'Add a card it waits on' })).toBeDefined();
});

// Bug: a card blocked on Patrick cannot be answered, a rejection goes out with no note, or an
// approval sends the wrong decision; a worker's tick does not show. Tier: Medium (the waiting
// card's approve or reject, the part of the board an agent's work depends on).
test('block a card on me, reject one wait with a note, approve another, and watch a step tick', async () => {
  const user = userEvent.setup();
  const server = seeded([makeTask(4, { title: 'Write the docs', status: 'queued' })]);
  render(<BoardHarness transport={server.transport} />);
  await screen.findByRole('region', { name: 'Doing' });
  await user.click(await within(column('Queued')).findByText('Write the docs'));
  const panel = screen.getByRole('complementary', { name: 'Card' });

  // block it on Patrick himself: a reason is required, then it waits on him
  await user.click(within(panel).getByRole('button', { name: /Status Queued/ }));
  await user.click(within(panel).getByRole('menuitem', { name: /Blocked/ }));
  await user.click(within(panel).getByRole('radio', { name: 'Me' }));
  await user.click(within(panel).getByRole('button', { name: 'Move to Blocked' }));
  expect(await within(panel).findByText(/A reason is required/)).toBeDefined();
  await user.click(within(panel).getByRole('textbox', { name: 'Why is it blocked' }));
  await user.paste('Which tone?');
  await user.click(within(panel).getByRole('button', { name: 'Move to Blocked' }));
  expect(await within(panel).findByRole('group', { name: 'Waiting on you' })).toBeDefined();
  expect(server.sent('POST', '/tasks/4/move')).toEqual({
    version: 1,
    to: 'blocked',
    reason: 'Which tone?',
    blockedBy: 'patrick',
  });
  expect(screen.getByText('2 waiting on you.')).toBeDefined();

  // reject the fan: the note is required, and the card returns to In progress with it
  await user.click(within(column('Held')).getByText('Order the GPU fan'));
  await user.click(await within(panel).findByRole('button', { name: 'Reject' }));
  await user.click(within(panel).getByRole('button', { name: 'Send rejection' }));
  expect(await within(panel).findByText(/Say what to change/)).toBeDefined();
  expect(server.sent('POST', '/tasks/3/move')).toBeUndefined();
  await user.click(within(panel).getByRole('textbox', { name: 'Why? recon reads this' }));
  await user.paste('Take the Arctic one');
  await user.click(within(panel).getByRole('button', { name: 'Send rejection' }));
  expect(await within(column('Doing')).findByText('Order the GPU fan')).toBeDefined();
  expect(server.sent('POST', '/tasks/3/move')).toEqual({
    version: 1,
    to: 'inProgress',
    decision: 'rejected',
    reason: 'Take the Arctic one',
  });
  expect(await within(panel).findByText(/Rejected: Take the Arctic one/)).toBeDefined();

  // approve the new card from the board: no note, and it returns to In progress
  await user.click(within(column('Held')).getByText('Write the docs'));
  await user.click(await within(panel).findByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(within(column('Doing')).queryByText('Write the docs')).not.toBeNull());
  expect(server.sent('POST', '/tasks/4/move')).toEqual({
    version: 2,
    to: 'inProgress',
    decision: 'approved',
  });
  expect(screen.queryByText(/waiting on you\./)).toBeNull();

  // a worker's step ticks live over the socket
  await server.push({
    type: 'rowUpdated',
    kind: 'taskTodo',
    row: makeTodo(11, 1, { done: true, updatedAt: new Date().toISOString() }),
  });
  expect(within(column('Doing')).getByText('2/2 steps')).toBeDefined();
});

// Bug: an edit to a field, a dependency or a link is sent against the wrong card version or lost,
// a dependency that closes a loop is saved, a repo path links nowhere useful, or switching to the
// global board shows no No project lane. Tier: Medium (the panel's in-place editing and the
// board's scope switch).
test('edit a field, a dependency and the links in place, and read the global board', async () => {
  const user = userEvent.setup();
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await user.click(
    await within(await screen.findByRole('region', { name: 'Doing' })).findByText('Board schema'),
  );
  const panel = screen.getByRole('complementary', { name: 'Card' });

  // a web link opens in a new tab; a repo path is text with a copy button
  const web = within(panel).getByRole('link', { name: 'https://example.com/spec' });
  expect(web.getAttribute('target')).toBe('_blank');
  expect(within(panel).getByText('docs/contracts/tasks.md')).toBeDefined();
  expect(within(panel).getByRole('button', { name: 'Copy docs/contracts/tasks.md' })).toBeDefined();

  await user.click(within(panel).getByRole('button', { name: 'Edit exit test' }));
  await user.click(within(panel).getByRole('textbox', { name: 'Exit test' }));
  await user.paste('Routes suite is green');
  await user.click(within(panel).getByRole('button', { name: 'Save' }));
  expect(await within(panel).findByText('Routes suite is green')).toBeDefined();
  expect(server.sent('PATCH', '/tasks/1')).toEqual({
    version: 1,
    exitTest: 'Routes suite is green',
  });

  // card 2 waits on card 1, so making card 1 wait on card 2 is refused on the spot
  await user.click(within(panel).getByRole('button', { name: 'Edit waits on' }));
  await user.selectOptions(
    within(panel).getByRole('combobox', { name: 'Add a card it waits on' }),
    '2',
  );
  await user.click(within(panel).getByRole('button', { name: 'Add' }));
  expect((await within(panel).findByRole('alert')).textContent).toContain(
    'That would make a loop.',
  );
  expect(server.tasks.get(1)?.dependsOn).toEqual([]);
  await user.selectOptions(
    within(panel).getByRole('combobox', { name: 'Add a card it waits on' }),
    '3',
  );
  await user.click(within(panel).getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(server.tasks.get(1)?.dependsOn).toEqual([3]));
  expect(server.sent('PATCH', '/tasks/1')).toEqual({ version: 2, dependsOn: [3] });

  // the global board reads every project, and ends with the cards that have no project
  await user.click(screen.getByRole('radio', { name: 'All projects' }));
  expect(await screen.findByText('No project')).toBeDefined();
  expect(server.requests.some((request) => request.path === '/board')).toBe(true);
});

// Bug: an agent's write to the notes is silently overwritten by the owner's save, or the owner's
// draft is lost when the hub refuses it. Tier: Medium (the notes conflict, the one place two
// writers collide on text).
test('a save over notes an agent changed keeps the draft, shows theirs, and saves over them only when asked', async () => {
  const user = userEvent.setup();
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await user.click(
    await within(await screen.findByRole('region', { name: 'Doing' })).findByText('Board schema'),
  );
  const panel = screen.getByRole('complementary', { name: 'Card' });

  await user.click(within(panel).getByRole('button', { name: 'Edit' }));
  const editor = within(panel).getByRole('textbox', { name: 'Card notes' });
  await user.clear(editor);
  await user.paste('My plan for the routes');

  // the agent saves the notes meanwhile; the socket is down, so the owner learns when saving
  server.agentWrites(1, {
    notes: '## Approach\nRoutes follow the contract.\nAgent: rate limit POST only',
  });
  await user.click(within(panel).getByRole('button', { name: 'Save' }));

  expect(
    await within(panel).findByText(/These notes changed while you were editing/),
  ).toBeDefined();
  expect(within(panel).getByDisplayValue('My plan for the routes')).toBeDefined();
  expect(within(panel).getByText('Agent: rate limit POST only')).toBeDefined();
  expect(server.tasks.get(1)?.notes).toContain('Agent: rate limit');

  // saving mine over theirs is a choice, and it sends the fresh version
  await user.click(within(panel).getByRole('button', { name: 'Save mine over theirs' }));
  await waitFor(() => expect(server.tasks.get(1)?.notes).toBe('My plan for the routes'));
  expect(server.sent('PATCH', '/tasks/1')).toEqual({ version: 2, notes: 'My plan for the routes' });
  expect(await within(panel).findByText('My plan for the routes')).toBeDefined();
});
