import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import { MemoryRouter } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import { makeLibrary } from '../../library/testServer';
import { OrgPage } from '../OrgPage';
import { fakeHub, json, testQueryClient } from '@/test/kit';

afterEach(cleanup);

/**
 * GET and PUT /org/verifiers and GET /agents over the injected fetch: the PUT replaces the stored
 * list, refuses an id that is not an agent with 404 as the server does, and every body is kept.
 */
const verifiersHub = (): { transport: Transport; puts: Array<unknown> } => {
  const library = makeLibrary();
  const agents = library.agents.map((agent, index) => ({
    ...agent,
    verifierLens: ['code', null, 'security'][index] ?? null,
  }));
  let stored = { verifierAgentIds: [1, 2], updatedAt: '2026-11-07T12:00:00.000Z' };
  const puts: Array<unknown> = [];
  const { transport } = fakeHub(({ method, path, body: sent }) => {
    if (method === 'GET' && path === '/agents') {
      return json(agents);
    }
    if (method === 'GET' && path === '/org/verifiers') {
      return json(stored);
    }
    if (method === 'PUT' && path === '/org/verifiers' && sent !== undefined) {
      const body = sent as { verifierAgentIds: Array<number> };
      puts.push(body);
      if (!body.verifierAgentIds.every((id) => agents.some((agent) => agent.id === id))) {
        return json({ error: 'No such agent' }, 404);
      }
      stored = { ...stored, verifierAgentIds: body.verifierAgentIds };
      return json(stored);
    }
    return null;
  });
  return { transport, puts };
};

// Bug: an add or a remove on the Org page's Verifiers view sends only the agent it changed, or a
// list without the ones already allowed, and since the PUT replaces the whole list the org loses
// its other verifiers. Tier: Medium (the view's user flow over GET and PUT /org/verifiers).
test('adding and removing a verifier each saves the whole list at once', async () => {
  const { transport, puts } = verifiersHub();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={testQueryClient()}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={['/org?view=verifiers']}>
            <OrgPage />
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );

  const list = await screen.findByRole('list', { name: 'Allowed verifiers' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  // recon has no lens: allowed, but it never runs
  expect(within(list).getByText('Never runs')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Add agent' }));
  const withLens = screen.getByRole('group', { name: 'With a lens' });
  await user.click(within(withLens).getByRole('button', { name: /planner/ }));
  expect(await within(list).findByText('planner')).toBeTruthy();

  await user.click(within(list).getByRole('button', { name: 'Remove executor' }));
  await screen.findByText('2 of 50');

  expect(puts).toEqual([{ verifierAgentIds: [1, 2, 3] }, { verifierAgentIds: [2, 3] }]);
});
