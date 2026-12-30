import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { SessionTreeEntry } from './api/types';
import type { SessionsServer } from './testServer';
import { fakeSessionsServer, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

const changelogId = '55555555-5555-4555-8555-555555555555';
const releaseId = '66666666-6666-4666-8666-666666666666';
const migrationId = '77777777-7777-4777-8777-777777777777';
const leadId = '88888888-8888-4888-8888-888888888888';

const finished = {
  state: 'idle',
  lastOutcome: 'finished',
  lastRunAt: '2026-10-30T12:30:00.000Z',
  active: false,
  agentsRunning: 0,
} as const;

const otherSessions = (): Array<SessionTreeEntry> => [
  sessionEntry(changelogId, { ...finished, title: 'Tidy the changelog' }),
  sessionEntry(releaseId, { ...finished, title: 'Plan the release' }),
  sessionEntry(migrationId, { ...finished, title: 'Review the migration' }),
  sessionEntry(leadId, {
    ...finished,
    title: 'Lead of two agents',
    agentsRunning: 2,
    active: true,
  }),
];

interface Page {
  readonly user: ReturnType<typeof userEvent.setup>;
  readonly server: SessionsServer;
}

const setUp = async (refuseBulkRetire: Record<string, string> = {}): Promise<Page> => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({}, { others: otherSessions(), refuseBulkRetire });
  render(<SessionsHarness transport={server.transport} entry="/sessions" />);
  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  await within(list).findByRole('option', { name: /Tidy the changelog/ });
  return { user, server };
};

const row = (title: RegExp): HTMLElement =>
  within(screen.getByRole('listbox', { name: 'Sessions' })).getByRole('option', { name: title });
const optionsNamed = (title: RegExp): Array<HTMLElement> =>
  within(screen.getByRole('listbox', { name: 'Sessions' })).queryAllByRole('option', {
    name: title,
  });
const bulkRequests = (server: SessionsServer): SessionsServer['requests'] =>
  server.requests.filter((request) => request.method === 'PATCH' && request.path === '/sessions');

test('Medium: Select ticks sessions, Retire takes them out of All with no dialog, Undo brings back exactly those', async () => {
  const { user, server } = await setUp();

  await user.click(screen.getByRole('button', { name: 'Select' }));
  expect(screen.getByRole('button', { name: 'Done' }).getAttribute('aria-pressed')).toBe('true');
  expect(row(/Lead of two agents/).getAttribute('aria-disabled')).toBe('true');
  expect(
    within(row(/Lead of two agents/)).getByText('Can’t retire while 2 agents under it run'),
  ).toBeDefined();

  await user.click(row(/Lead of two agents/));
  expect(screen.getByText('0 selected')).toBeDefined();
  await user.click(row(/Tidy the changelog/));
  await user.click(row(/Plan the release/));
  expect(screen.getByText('2 selected')).toBeDefined();

  await user.type(screen.getByRole('searchbox', { name: 'Search sessions' }), 'changelog');
  expect(screen.getByText('· 1 not shown')).toBeDefined();
  await user.clear(screen.getByRole('searchbox', { name: 'Search sessions' }));

  await user.click(screen.getByRole('button', { name: 'Retire 2 sessions' }));

  expect(await screen.findByText('Retired 2 sessions.')).toBeDefined();
  expect(bulkRequests(server)).toEqual([
    {
      method: 'PATCH',
      path: '/sessions',
      body: { ids: [changelogId, releaseId], retired: true },
    },
  ]);
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  await waitFor(() => expect(optionsNamed(/Tidy the changelog/)).toEqual([]));
  expect(optionsNamed(/Plan the release/)).toEqual([]);
  expect(row(/Review the migration/)).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Undo' }));

  expect(await screen.findByText('Brought back 2 sessions.')).toBeDefined();
  expect(bulkRequests(server).at(-1)?.body).toEqual({
    ids: [changelogId, releaseId],
    retired: false,
  });
  await waitFor(() => expect(optionsNamed(/Tidy the changelog/)).toHaveLength(1));
  expect(optionsNamed(/Plan the release/)).toHaveLength(1);
});

test('Medium: a refused session shows its reason, stays ticked, and Undo covers only those retired', async () => {
  const reason =
    'a sub-agent started running. Wait for it to finish or stop it, then retire again.';
  const { user, server } = await setUp({ [migrationId]: reason });

  await user.click(screen.getByRole('button', { name: 'Select' }));
  await user.click(row(/Tidy the changelog/));
  await user.click(row(/Review the migration/));
  await user.click(screen.getByRole('button', { name: 'Retire 2 sessions' }));

  expect(await screen.findByText('1 of 2 retired · 1 not retired.')).toBeDefined();
  expect(screen.getByText(`“Review the migration”: ${reason}`)).toBeDefined();
  expect(screen.getByText('1 selected')).toBeDefined();
  expect(row(/Review the migration/).getAttribute('aria-selected')).toBe('true');

  await user.click(screen.getByRole('button', { name: 'Undo 1' }));
  await screen.findByText('Brought back 1 session.');
  expect(bulkRequests(server).at(-1)?.body).toEqual({ ids: [changelogId], retired: false });
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
});

test('Medium: a retire the hub never answers keeps the ticks, and pressing Retire again retries', async () => {
  const { user, server } = await setUp();

  await user.click(screen.getByRole('button', { name: 'Select' }));
  await user.click(row(/Tidy the changelog/));
  server.dropNextBulkRetire();
  await user.click(screen.getByRole('button', { name: 'Retire 1 session' }));

  expect(
    await screen.findByText('The hub didn’t answer, so nothing changed.', { exact: false }),
  ).toBeDefined();
  expect(screen.getByText('1 selected')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Done' })).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Retire 1 session' }));
  expect(await screen.findByText('Retired 1 session.')).toBeDefined();
  expect(screen.queryByText('Not retired.')).toBeNull();
});
