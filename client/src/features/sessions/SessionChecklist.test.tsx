import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';

import type { SessionChecklist } from '@shared/validation/SessionChecklist';

import { makeTask, makeTodo } from '../board/fixtures';
import { checklistItem } from './checklist/fixtures';
import { fakeSessionsServer, rootId, SessionsHarness } from './testServer';

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});
beforeEach(() => window.localStorage.clear());

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const cards = (): SessionChecklist => ({
  items: [
    checklistItem(1, { title: 'Design the panel', status: 'done' }),
    checklistItem(2, {
      title: 'Build the tray',
      status: 'inProgress',
      assignedAgentName: 'Frontend Engineer',
      dependsOn: [1],
      line: {
        text: 'Building the fold toggle',
        progress: { done: 3, total: 7 },
        changedAt: minutesAgo(42),
      },
    }),
    checklistItem(3, { title: 'Run the full suite', status: 'queued', dependsOn: [2] }),
    checklistItem(4, {
      title: 'Merge the pull request',
      status: 'blocked',
      blockedBy: 'patrick',
      line: { text: 'approve the merge', progress: null, changedAt: minutesAgo(5) },
    }),
    checklistItem(5, {
      title: 'Phone layout',
      status: 'blocked',
      blockedBy: 'lead',
      blockedOnName: 'Director of Engineering',
      line: { text: 'tray height at 400 px', progress: null, changedAt: minutesAgo(18) },
    }),
    checklistItem(6, { title: 'Docs entry', status: 'backlog' }),
    checklistItem(7, { title: 'Verifier lens', status: 'backlog' }),
    checklistItem(8, { title: 'Old mockup pass', status: 'parked' }),
    checklistItem(9, { title: 'Dropped spike', status: 'cancelled' }),
  ],
});

const tabFromTo = async (
  user: ReturnType<typeof userEvent.setup>,
  from: HTMLElement,
  target: HTMLElement,
): Promise<void> => {
  from.focus();
  for (let stops = 0; stops < 6 && document.activeElement !== target; stops += 1) {
    await user.tab();
  }
  expect(document.activeElement).toBe(target);
};

const expectTooltipText = async (text: string | RegExp): Promise<void> => {
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
};

const tabToTooltip = async (
  user: ReturnType<typeof userEvent.setup>,
  from: HTMLElement,
  target: HTMLElement,
  text: string,
): Promise<void> => {
  await tabFromTo(user, from, target);
  await expectTooltipText(text);
};

const taskFrame = (id: number, status: 'done'): unknown => ({
  type: 'rowUpdated',
  kind: 'task',
  row: makeTask(id, { title: 'Run the full suite', status, dependsOn: [2] }),
});

test('Medium: a card’s box flips when it moves, a ticked step refreshes its line, a stale line says so, an owner block says it waits on you', async () => {
  const user = userEvent.setup();
  const held = cards();
  const server = fakeSessionsServer({}, { checklists: { [rootId]: held } });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();

  const tray = await screen.findByRole('region', { name: 'Checklist' });
  expect(await within(tray).findByRole('button', { name: /Checklist 1 of 7/ })).toBeTruthy();
  expect(within(tray).getByText('· 1 needs you')).toBeTruthy();
  const rowOf = (title: string): HTMLElement => {
    const row = within(tray)
      .getAllByRole('listitem')
      .find((candidate) => candidate.textContent.includes(title));
    if (row === undefined) throw new Error(`No row titled ${title}`);
    return row;
  };
  expect(within(tray).getAllByRole('listitem')).toHaveLength(5);
  expect(within(tray).getAllByRole('listitem')[0]?.textContent).toContain('Design the panel');

  const working = rowOf('Build the tray').textContent;
  expect(working).toContain('Working: Build the tray');
  expect(working).toContain('Building the fold toggle');
  expect(working).toContain('3/7');
  expect(working).toContain('◷ no update for 42 min');
  const owner = rowOf('Merge the pull request');
  expect(owner.textContent).toContain('Waits on you: Merge the pull request');
  expect(owner.textContent).toContain('Waiting on you: approve the merge');
  expect(within(owner).getByRole('link', { name: 'Open in Inbox ›' })).toBeTruthy();
  expect(rowOf('Phone layout').textContent).toContain(
    'Waiting on Director of Engineering: tray height at 400 px',
  );

  const workingRow = rowOf('Build the tray');
  await tabFromTo(user, within(tray).getByRole('switch', { name: 'Hide done' }), workingRow);
  await expectTooltipText(/Frontend Engineer · #2 · Working \d+[mh]/);
  await expectTooltipText('Building the fold toggle · last changed 42 min ago');
  await tabToTooltip(
    user,
    workingRow,
    rowOf('Merge the pull request'),
    'Waiting on you: approve the merge · last changed 5 min ago',
  );

  held.items = held.items.map((item) => (item.id === 3 ? { ...item, status: 'done' } : item));
  await server.socket.push(taskFrame(3, 'done'));
  await waitFor(() => expect(rowOf('Run the full suite').textContent).toContain('Done: '));
  expect(within(tray).getByRole('button', { name: /Checklist 2 of 7/ })).toBeTruthy();

  held.items = held.items.map((item) =>
    item.id === 2
      ? {
          ...item,
          line: {
            text: 'Running the tests',
            progress: { done: 5, total: 7 },
            changedAt: minutesAgo(0),
          },
        }
      : item,
  );
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'taskTodo',
    row: makeTodo(9, 2, { done: true }),
  });
  await within(tray).findByText('Running the tests');
  expect(within(tray).queryByText('Building the fold toggle')).toBeNull();
  expect(within(tray).queryByText(/no update for/)).toBeNull();

  await user.click(within(tray).getByRole('button', { name: 'Show all 9 ▾' }));
  expect(within(tray).getAllByRole('listitem')).toHaveLength(9);
  await user.click(within(tray).getByRole('switch', { name: 'Hide done' }));
  expect(within(tray).queryByText(/Design the panel/)).toBeNull();
  expect(within(tray).getByRole('button', { name: /Checklist 2 of 7/ })).toBeTruthy();
});

test('Medium: Hide done also hides parked and cancelled cards, and the count leaves them out either way', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({}, { checklists: { [rootId]: cards() } });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  const tray = await screen.findByRole('region', { name: 'Checklist' });
  await user.click(await within(tray).findByRole('button', { name: 'Show all 9 ▾' }));
  expect(within(tray).getByText(/Old mockup pass/)).toBeTruthy();
  expect(within(tray).getByText(/Dropped spike/)).toBeTruthy();
  expect(within(tray).getByRole('button', { name: /Checklist 1 of 7/ })).toBeTruthy();

  await user.click(within(tray).getByRole('switch', { name: 'Hide done' }));
  expect(within(tray).queryByText(/Design the panel/)).toBeNull();
  expect(within(tray).queryByText(/Old mockup pass/)).toBeNull();
  expect(within(tray).queryByText(/Dropped spike/)).toBeNull();
  expect(within(tray).getAllByRole('listitem')).toHaveLength(6);
  expect(within(tray).getByRole('button', { name: /Checklist 1 of 7/ })).toBeTruthy();
});

test('Medium: a burst of ticked steps refetches the checklist once, after the burst, not once per tick', async () => {
  const server = fakeSessionsServer({}, { checklists: { [rootId]: cards() } });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();
  await screen.findByRole('region', { name: 'Checklist' });
  const checklistReads = (): number =>
    server.requests.filter((request) => request.path === `/sessions/${rootId}/checklist`).length;
  expect(checklistReads()).toBe(1);

  jest.useFakeTimers();
  act(() => {
    for (let tick = 0; tick < 20; tick += 1) {
      server.socket.onmessage?.({
        data: JSON.stringify({
          type: 'rowUpdated',
          kind: 'taskTodo',
          row: makeTodo(100 + tick, 2, { done: true }),
        }),
      } as MessageEvent);
    }
  });
  act(() => {
    jest.advanceTimersByTime(250);
  });
  expect(checklistReads()).toBe(1);
  await act(async () => {
    jest.advanceTimersByTime(100);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  });
  expect(checklistReads()).toBe(2);
});

test('Medium: an empty checklist is one line, with no panel, and its explanation shows on focus', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({}, {});
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  await server.socket.open();

  const tray = await screen.findByRole('region', { name: 'Checklist' });
  expect(await within(tray).findByText('nothing yet')).toBeTruthy();
  expect(within(tray).queryByRole('button')).toBeNull();
  expect(within(tray).queryByText('Nothing handed down yet.')).toBeNull();

  await user.tab();
  for (let stops = 0; stops < 40 && !tray.contains(document.activeElement); stops += 1) {
    await user.tab();
  }
  expect(tray.contains(document.activeElement)).toBe(true);
  await expectTooltipText(/Nothing handed down yet\. Cards this session files or leads/);
});
