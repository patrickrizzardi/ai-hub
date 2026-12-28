import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, SessionsHarness } from './testServer';

afterEach(cleanup);

test('Medium: Bring back on an agentless session only flips retired, so it returns with no agent; it asks for a new agent and gives the session to it', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer({}, { rootOver: { agentId: null, retired: true } });
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  await user.click(await screen.findByRole('button', { name: 'Bring back' }));
  const dialog = await screen.findByRole('dialog', { name: 'Choose a new agent' });
  const bringBack = within(dialog).getByRole('button', { name: 'Bring back' });
  await user.click(bringBack);
  expect(server.requests.some((request) => request.method === 'PATCH')).toBe(false);

  await user.click(await within(dialog).findByRole('radio', { name: /executor/ }));
  await user.click(bringBack);

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByRole('button', { name: 'Retire' })).toBeDefined();
  expect(screen.queryByText('deleted agent')).toBeNull();
  expect(screen.getAllByText('executor').length).toBeGreaterThan(0);
  expect(server.requests.filter((request) => request.method === 'PATCH')).toEqual([
    { method: 'PATCH', path: `/sessions/${rootId}` },
  ]);
});
