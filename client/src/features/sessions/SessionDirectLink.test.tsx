import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { holdReadsUntilSocketOpens, releaseReads } from '@/lib/socketGate';

import { fakeSessionsServer, rootId, SessionsHarness } from './testServer';

afterEach(cleanup);

test('Medium: a session opened from its link shows the placeholder "agent" until the socket opens and releases the agents list', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  holdReadsUntilSocketOpens(client, 'inbox');
  const server = fakeSessionsServer();
  render(
    <SessionsHarness
      transport={server.transport}
      client={client}
      entry={`/sessions?id=${rootId}`}
    />,
  );

  const tree = await screen.findByRole('listbox', { name: 'Agents' });
  const conversation = screen.getByRole('region', { name: 'Conversation' });
  const composer = within(conversation).getByRole('textbox', { name: /^Message / });
  expect(composer.getAttribute('aria-label')).not.toMatch(/^Message agent\b/);
  expect(within(tree).queryByRole('option', { name: /^agent\b/i })).toBeNull();
  expect(within(conversation).queryByText('agent')).toBeNull();
  expect(within(conversation).getAllByText(/Loading the agent/).length).toBeGreaterThan(0);

  act(() => releaseReads(client, 'inbox'));
  await within(conversation).findByRole('textbox', { name: 'Message planner' });
  expect(within(tree).getByRole('option', { name: /planner/ })).toBeDefined();
});
