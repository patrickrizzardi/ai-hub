import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

// the global board draws one band of columns per project, then the No project band; every card
// here is in project 1 (ai-hub), the first band
const column = (name: string): HTMLElement => {
  const [first] = screen.getAllByRole('region', { name });
  if (first === undefined) {
    throw new Error(`No ${name} column`);
  }
  return first;
};
const findColumn = async (name: string): Promise<HTMLElement> => {
  await screen.findAllByRole('region', { name });
  return column(name);
};
const dragTo = (card: HTMLElement, statusLabel: string): void => {
  const dataTransfer = { setData: (): void => undefined, effectAllowed: '' };
  fireEvent.dragStart(card, { dataTransfer });
  // the targets exist only while a card is in hand
  const [zone] = screen.getAllByRole('group', { name: `Move to ${statusLabel}` });
  if (zone === undefined) {
    throw new Error(`No drop target for ${statusLabel}`);
  }
  fireEvent.drop(zone, { dataTransfer });
};

// Bug: /board reads one project instead of every project, or drops the No project lane; a card is
// created in the wrong place (the wrong column, or no project), or a drag does not move it, or moves
// it without the hub's say. Tier: Medium (the global board's lanes, create and drag, through the real
// component tree with the network mocked at the HTTP boundary).
test('the global board reads every project, and a card is created in Backlog and dragged to Queued', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);

  // every project's board, a lane per project and the No project lane last, with no project switch;
  // the card waiting on the owner is called out
  expect(await screen.findByRole('link', { name: 'Board' })).toBeDefined();
  await findColumn('Doing');
  expect(await within(column('Doing')).findByText('Board schema')).toBeDefined();
  expect(screen.getByText('ai-hub')).toBeDefined();
  expect(screen.getByText('No project')).toBeDefined();
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  expect(screen.getByText('1 waiting on you.')).toBeDefined();
  expect(screen.getByText('You and permitted agents move cards out')).toBeDefined();
  expect(screen.queryByText(/Patrick/)).toBeNull();
  expect(server.requests.filter((request) => request.path.startsWith('/board'))).toEqual([
    { method: 'GET', path: '/board', body: undefined },
  ]);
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
  dragTo(within(column('Backlog')).getByRole('button', { name: /Write the docs/ }), 'Queued');
  expect(await within(column('Queued')).findByText('Write the docs')).toBeDefined();
  expect(server.sent('POST', '/tasks/4/move')).toEqual({ version: 1, to: 'queued' });
});

test('Medium: a card title over the shared 300-character limit is refused in the form, not sent to the hub as a 400', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await findColumn('Doing');
  await user.click(screen.getByRole('button', { name: 'New card in Backlog' }));
  await user.click(screen.getByRole('textbox', { name: 'Card title' }));
  await user.paste('x'.repeat(301));
  await user.keyboard('{Enter}');
  expect((await screen.findByRole('alert')).textContent).toBe('A title is at most 300 characters.');
  expect(server.sent('POST', '/tasks')).toBeUndefined();
});

// Bug: a dropped connection shows the browser's "Failed to fetch", or is worded "nothing was sent"
// when the hub may have committed the card, and the composer invites a blind retry that duplicates
// it; Enter pressed twice creates two cards. Tier: Medium (the composer's failure and
// double-submit, split from the create flow so each stays well inside the 1 s limit).
test('a create that never reached the hub says so, and Enter twice makes one card', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await findColumn('Doing');
  await user.click(screen.getByRole('button', { name: 'New card in Backlog' }));
  const title = screen.getByRole('textbox', { name: 'Card title' });
  await user.click(title);
  await user.paste('Write the docs');

  server.breakNext('POST', '/tasks');
  await user.keyboard('{Enter}');
  const unsent = await screen.findByRole('alert');
  expect(unsent.textContent).toContain('not confirmed');
  expect(unsent.textContent).not.toContain('Failed to fetch');
  // the board was read again before the person is offered a retry
  expect(server.requests.filter((r) => r.path === '/board')).toHaveLength(2);

  act(() => {
    fireEvent.keyDown(title, { key: 'Enter' });
    fireEvent.keyDown(title, { key: 'Enter' });
  });
  expect(await within(column('Backlog')).findByText('Write the docs')).toBeDefined();
  expect(server.requests.filter((r) => r.method === 'POST' && r.path === '/tasks')).toHaveLength(1);
});

// Bug: a start is let through while a dependency is open, or refused with no reason and no way to
// fix it. Tier: Medium (the refused start, which every agent's accept also meets).
test('a start is refused while a dependency is open, and the refusal says which card and how to fix it', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await user.click(await within(await findColumn('Queued')).findByText('REST routes'));
  const panel = screen.getByRole('complementary', { name: 'Card' });

  await user.click(await within(panel).findByRole('button', { name: 'Start' }));
  const refusal = await within(panel).findByRole('alert');
  expect(refusal.textContent).toContain("#2 can't go to In progress yet.");
  expect(refusal.textContent).toContain('#1 (In progress)');
  expect(refusal.textContent).toContain('reaches Done');
  expect(refusal.textContent).toContain('The move did not happen: #2 is Queued');
  expect(within(column('Queued')).getByText('REST routes')).toBeDefined();
  await user.click(within(refusal).getByRole('button', { name: 'Edit dependencies' }));
  expect(within(panel).getByRole('combobox', { name: 'Add a card it waits on' })).toBeDefined();
});

// Bug: a card cannot be blocked on the owner, or is blocked with no reason, or the wait does not show
// in the count. Tier: Medium (the Blocked question, the entry to every approval).
test('block a card on me: a reason is required, then it waits on me', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded([makeTask(4, { title: 'Write the docs', status: 'queued' })]);
  render(<BoardHarness transport={server.transport} />);
  await findColumn('Doing');
  await user.click(await within(column('Queued')).findByText('Write the docs'));
  const panel = screen.getByRole('complementary', { name: 'Card' });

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
});

// Bug: a rejection goes out with no note, or the note does not reach the asking agent. Tier: Medium
// (the reject half of a waiting card's answer, the part an agent's work depends on).
test('reject a waiting card: the note is required, and the card returns to In progress with it', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await findColumn('Doing');
  await user.click(await within(column('Held')).findByText('Order the GPU fan'));
  const panel = screen.getByRole('complementary', { name: 'Card' });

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
});

// Bug: an approval sends the wrong decision or needs a note, or a worker's tick does not show live.
// Tier: Medium (the approve half of a waiting card's answer, and the live steps over the socket).
test('approve a waiting card with no note, and watch a worker’s step tick', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await findColumn('Doing');
  await user.click(await within(column('Held')).findByText('Order the GPU fan'));
  const panel = screen.getByRole('complementary', { name: 'Card' });

  await user.click(await within(panel).findByRole('button', { name: 'Approve' }));
  await waitFor(() =>
    expect(within(column('Doing')).queryByText('Order the GPU fan')).not.toBeNull(),
  );
  expect(server.sent('POST', '/tasks/3/move')).toEqual({
    version: 1,
    to: 'inProgress',
    decision: 'approved',
  });
  expect(screen.queryByText(/waiting on you\./)).toBeNull();

  await server.push({
    type: 'rowUpdated',
    kind: 'taskTodo',
    row: makeTodo(11, 1, { done: true, updatedAt: new Date().toISOString() }),
  });
  expect(within(column('Doing')).getByText('2/2 steps')).toBeDefined();
});

// Bug: a link to one card (/board?card=<id>, as the Inbox sends) opens the board with no card open;
// an edit to a field, a dependency or a link is sent against the wrong card version or lost, a
// dependency that closes a loop is saved, or a repo path links nowhere useful. Tier: Medium (the
// card deep link, and the panel's in-place editing).
test('a card link opens the card, and a field, a dependency and the links are edited in place', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} path="/board?card=1" />);
  const panel = await screen.findByRole('complementary', { name: 'Card' });
  expect(await within(panel).findByRole('button', { name: 'Board schema' })).toBeDefined();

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
});

// Bug: an agent's write to the notes is silently overwritten by the owner's save, or the owner's
// draft is lost when the hub refuses it. Tier: Medium (the notes conflict, the one place two
// writers collide on text).
test('a save over notes an agent changed keeps the draft, shows theirs, and saves over them only when asked', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await user.click(await within(await findColumn('Doing')).findByText('Board schema'));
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

const openCard = async (
  user: ReturnType<typeof userEvent.setup>,
  region: string,
  title: string,
): Promise<HTMLElement> => {
  await user.click(await within(await findColumn(region)).findByText(title));
  return screen.getByRole('complementary', { name: 'Card' });
};

// Bug: the exit test editor keeps its first draft for the card's life, so reopening it shows a
// stale value (or an agent's newer value is hidden), and a save writes that stale draft against the
// current version with no 409, silently overwriting the agent; after a 409 the editor hides the
// card's new value, so a second Save overwrites the agent's change unseen. Tier: Medium (an inline editor on
// the card; the owner's write over an agent's).
test('the exit test editor reopens on what the card holds now, and a save from a stale view is refused beside it', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  const panel = await openCard(user, 'Doing', 'Board schema');

  // a draft that was cancelled does not come back
  await user.click(within(panel).getByRole('button', { name: 'Edit exit test' }));
  await user.click(within(panel).getByRole('textbox', { name: 'Exit test' }));
  await user.paste('draft I gave up on');
  await user.click(within(panel).getByRole('button', { name: 'Cancel' }));

  // the agent sets it and the page hears over the socket; reopening shows the agent's value
  const written = server.agentWrites(1, { exitTest: 'Agent: suite is green' });
  await server.push({ type: 'rowUpdated', kind: 'task', row: written });
  await user.click(within(panel).getByRole('button', { name: 'Edit exit test' }));
  const field = within(panel).getByRole('textbox', { name: 'Exit test' });
  expect(field).toHaveProperty('value', 'Agent: suite is green');
  await user.clear(field);
  await user.paste('Mine');
  await user.click(within(panel).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(server.tasks.get(1)?.exitTest).toBe('Mine'));
  expect(server.sent('PATCH', '/tasks/1')).toEqual({ version: 2, exitTest: 'Mine' });

  // the agent writes again and the page has not heard: the save is refused at the editor
  await user.click(within(panel).getByRole('button', { name: 'Edit exit test' }));
  server.agentWrites(1, { exitTest: 'Agent: second thoughts' });
  await user.clear(within(panel).getByRole('textbox', { name: 'Exit test' }));
  await user.paste('Mine again');
  await user.click(within(panel).getByRole('button', { name: 'Save' }));
  const refusal = await within(panel).findByRole('alert');
  expect(refusal.textContent).toContain('This card changed while you were looking at it');
  expect(server.tasks.get(1)?.exitTest).toBe('Agent: second thoughts');
  // the agent's value is shown beside the draft that would replace it, not hidden behind it
  expect(refusal.textContent).toContain('Now: Agent: second thoughts');
  expect(
    within(panel)
      .getByRole('textbox', { name: 'Exit test' })
      .parentElement?.parentElement?.contains(refusal),
  ).toBe(true);
});

// Bug: a move refused because an agent moved the card first rolls the card back to the row the page
// held, or says nothing about it, so the person thinks their drag happened. Tier: Medium (the drag's
// optimistic move against the hub's 409 and its current row).
test('a drag refused as stale leaves the card where the hub holds it, and says the move did not happen', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  await user.click(await within(await findColumn('Doing')).findByText('Board schema'));

  // the agent sent the card to review; the page has not heard
  server.agentWrites(1, { status: 'needsReview' });
  dragTo(within(column('Doing')).getByRole('button', { name: /Board schema/ }), 'Queued');

  const refusal = await screen.findByText(/The move did not happen/);
  expect(refusal.closest('[role="alert"]')?.textContent).toContain('Needs review now');
  await waitFor(() => expect(within(column('Review')).queryByText('Board schema')).not.toBeNull());
  // REST routes names it as a dependency, so count cards, not titles: it is in no other column
  expect(within(column('Queued')).getByRole('button', { name: /^#2 REST routes/ })).toBeDefined();
  expect(within(column('Queued')).queryByRole('button', { name: /^#1 Board schema/ })).toBeNull();
  expect(within(column('Doing')).queryByRole('button', { name: /Board schema/ })).toBeNull();
});

// Bug: a failed save shows its message at the top of the panel, off-screen, and as the browser's
// "Failed to fetch" or as "nothing was sent" when it may have landed; the notes draft is lost with
// it, and a fresh editor opened later still shows the old message. Tier: Medium (where and how a failed write
// is reported, for the one editor with a long text).
test('a notes save that never reached the hub says so beside the notes and keeps the draft', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  const panel = await openCard(user, 'Doing', 'Board schema');

  await user.click(within(panel).getByRole('button', { name: 'Edit' }));
  const editor = within(panel).getByRole('textbox', { name: 'Card notes' });
  await user.clear(editor);
  await user.paste('My plan');
  server.breakNext('PATCH', '/tasks/1');
  await user.click(within(panel).getByRole('button', { name: 'Save' }));

  const refusal = await within(panel).findByRole('alert');
  expect(refusal.textContent).toContain('not confirmed');
  expect(refusal.textContent).not.toContain('Failed to fetch');
  expect(editor.parentElement?.contains(refusal)).toBe(true);
  expect(editor).toHaveProperty('value', 'My plan');

  // discarding the draft takes the message with it, and a new editor starts clean
  await user.click(within(panel).getByRole('button', { name: 'Cancel' }));
  await user.click(within(panel).getByRole('button', { name: 'Edit' }));
  expect(within(panel).queryByRole('alert')).toBeNull();
});

// Bug: clicking another card destroys the notes being edited or the rejection being written,
// because the panel is keyed by card; the owner loses a long draft for a misclick. Tier: Medium
// (drafts across the board's card switching).
test('a notes draft and a rejection note are still there when the owner comes back to the card', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  const panel = await openCard(user, 'Doing', 'Board schema');

  await user.click(within(panel).getByRole('button', { name: 'Edit' }));
  await user.clear(within(panel).getByRole('textbox', { name: 'Card notes' }));
  await user.paste('Half-written plan');
  await user.click(within(column('Queued')).getByText('REST routes'));
  await user.click(within(column('Held')).getByText('Order the GPU fan'));
  await user.click(await within(panel).findByRole('button', { name: 'Reject' }));
  await user.click(within(panel).getByRole('textbox', { name: 'Why? recon reads this' }));
  await user.paste('Take the other one');

  await user.click(within(column('Doing')).getByText('Board schema'));
  expect(within(panel).getByRole('textbox', { name: 'Card notes' })).toHaveProperty(
    'value',
    'Half-written plan',
  );
  await user.click(within(column('Held')).getByText('Order the GPU fan'));
  expect(within(panel).getByRole('textbox', { name: 'Why? recon reads this' })).toHaveProperty(
    'value',
    'Take the other one',
  );

  // Cancel drops the draft: coming back finds the notes as the card holds them
  await user.click(within(panel).getByRole('button', { name: 'Cancel' }));
  await user.click(within(column('Doing')).getByText('Board schema'));
  await user.click(within(panel).getByRole('button', { name: 'Cancel' }));
  await user.click(within(column('Queued')).getByText('REST routes'));
  await user.click(within(column('Doing')).getByText('Board schema'));
  expect(within(panel).queryByRole('textbox', { name: 'Card notes' })).toBeNull();
  await user.click(within(column('Held')).getByText('Order the GPU fan'));
  expect(within(panel).queryByRole('textbox', { name: 'Why? recon reads this' })).toBeNull();
});

type User = ReturnType<typeof userEvent.setup>;

/** Clicks Save trigger and waits for the form to close. */
const saveTrigger = async (user: User, panel: HTMLElement): Promise<void> => {
  await user.click(within(panel).getByRole('button', { name: 'Save trigger' }));
  await waitFor(() =>
    expect(within(panel).queryByRole('button', { name: 'Save trigger' })).toBeNull(),
  );
};

/** Edit trigger takes a date (a past one is refused client-side), then a file, on a parked card. */
const editTriggerToDateThenFile = async (
  user: User,
  server: BoardServer,
  panel: HTMLElement,
): Promise<void> => {
  await user.click(within(panel).getByRole('button', { name: 'Edit trigger' }));
  await user.click(within(panel).getByRole('radio', { name: 'On a date' }));
  const when = within(panel).getByLabelText('When');
  fireEvent.change(when, { target: { value: '2020-01-01T09:00' } });
  await user.click(within(panel).getByRole('button', { name: 'Save trigger' }));
  expect((await within(panel).findByRole('alert')).textContent).toBe(
    'That moment has already passed. Pick a later one.',
  );
  fireEvent.change(when, { target: { value: '2030-06-15T09:30' } });
  await saveTrigger(user, panel);
  const dated = server.sent('PATCH', '/tasks/2') as { trigger: { kind: string; at: string } };
  expect(dated.trigger.kind).toBe('date');
  expect(dated.trigger.at).toMatch(/^2030-06-15T09:30:00[+-]\d{2}:\d{2}$/);
  expect(Date.parse(dated.trigger.at)).toBe(new Date(2030, 5, 15, 9, 30).getTime());
  expect(within(panel).getByText(/^On Sat, Jun 15, 9:30\sAM$/)).toBeDefined();

  await user.click(within(panel).getByRole('button', { name: 'Edit trigger' }));
  expect(within(panel).getByLabelText('When')).toHaveProperty('value', '2030-06-15T09:30');
  await user.click(within(panel).getByRole('radio', { name: 'When a file changes' }));
  await user.click(
    within(panel).getByRole('textbox', { name: 'Which file or folder, in the ai-hub repo' }),
  );
  await user.paste(' server/modules/board/** ');
  await saveTrigger(user, panel);
  expect(server.sent('PATCH', '/tasks/2')).toEqual({
    version: 4,
    trigger: { kind: 'fileChange', path: 'server/modules/board/**' },
  });
  expect(within(panel).getByText('When server/modules/board/** changes')).toBeDefined();
  expect(server.requests.filter((r) => r.path === '/tasks/2/move')).toHaveLength(1);
};

// Bug: parking is two writes (the move, then the trigger); when the second fails the form retries
// the move too (parked to parked, refused) or reports the card as not parked, and an empty trigger
// does nothing at all; and a date trigger is sent in UTC or in the past, or a file trigger with no
// project's path, so the hub parks the card for the wrong moment. Tier: Medium (the Park question,
// a two-write flow).
test('park: an empty trigger says so, and a failed trigger leaves the card parked and retries only the trigger', async () => {
  const user = userEvent.setup({ delay: null });
  const server = seeded();
  render(<BoardHarness transport={server.transport} />);
  const panel = await openCard(user, 'Queued', 'REST routes');

  await user.click(within(panel).getByRole('button', { name: /Status Queued/ }));
  await user.click(within(panel).getByRole('menuitem', { name: /Parked/ }));
  await user.click(within(panel).getByRole('button', { name: 'Park it' }));
  const empty = await within(panel).findByRole('alert');
  expect(empty.textContent).toContain('Say what should bring it back');
  const field = within(panel).getByRole('textbox', { name: 'What should bring it back' });
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(server.sent('POST', '/tasks/2/move')).toBeUndefined();

  await user.click(field);
  await user.paste('Next quarter');
  server.breakNext('PATCH', '/tasks/2');
  await user.click(within(panel).getByRole('button', { name: 'Park it' }));
  expect(
    await within(panel).findByText(/#2 is parked; only its trigger was not saved/),
  ).toBeDefined();
  expect(server.tasks.get(2)?.status).toBe('parked');

  await saveTrigger(user, panel);
  expect(server.requests.filter((r) => r.path === '/tasks/2/move')).toHaveLength(1);
  expect(server.sent('PATCH', '/tasks/2')).toEqual({
    version: 2,
    trigger: { kind: 'text', text: 'Next quarter' },
  });

  await editTriggerToDateThenFile(user, server, panel);
});
