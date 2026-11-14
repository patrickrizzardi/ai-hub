import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import { MemoryRouter } from 'react-router';

import type { SshAccessPut } from '@shared/validation/SshAccess';

import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import type { SshAccess } from '../api/types';
import { SshGrantGroup } from './SshGrantGroup';

afterEach(cleanup);

const HOUR = 3_600_000;

// A base as the hub answers a PUT: `hours` null is no limit.
const baseOf = (id: number, level: SshAccess['level'], hours: number | null): SshAccess => {
  const now = Date.now();
  return {
    id,
    agentId: 7,
    kind: 'base',
    level,
    until: hours === null ? { kind: 'none' } : { kind: 'hours', hours },
    expiresAt: hours === null ? null : new Date(now + hours * HOUR).toISOString(),
    createdAt: new Date(now).toISOString(),
    revokedAt: null,
  };
};

/**
 * The agent's ssh-access routes over the injected fetch, as the server answers them: a PUT with no
 * live base and no level is a 400, a PUT replaces the base (keeping its level when none is sent),
 * and every PUT body is kept.
 */
const fakeHub = (): { transport: Transport; puts: Array<SshAccessPut> } => {
  let base: SshAccess | null = null;
  const puts: Array<SshAccessPut> = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const transport: Transport = {
    openSocket: null,
    fetch: async (input, init) => {
      await Promise.resolve();
      const path = new URL(input, 'http://localhost').pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      if (method === 'GET' && path === '/agents/7/ssh-access') {
        return json({ base, layer: null });
      }
      if (method === 'GET' && path === '/server-settings') {
        return json({ sshEnabled: true, updatedAt: null });
      }
      if (method === 'GET' && path === '/servers') {
        return json([{ id: 1 }]);
      }
      if (method === 'GET' && path === '/agents/7/ssh-request-setting') {
        return json({
          agentId: 7,
          canAsk: true,
          optedOutAt: null,
          unavailable: null,
          withdrawnRequestIds: [],
        });
      }
      if (method === 'PUT' && path === '/agents/7/ssh-access' && typeof init?.body === 'string') {
        const body = JSON.parse(init.body) as SshAccessPut;
        puts.push(body);
        const level = body.level ?? base?.level;
        if (level === undefined) {
          return json({ error: 'Invalid request', issues: [{ path: 'level' }] }, 400);
        }
        base = baseOf(puts.length, level, body.hours ?? null);
        return json(base);
      }
      return json({ error: `No fake route for ${method} ${path}` }, 404);
    },
  };
  return { transport, puts };
};

const renderGroup = (transport: Transport): void => {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <TransportProvider transport={transport}>
        <MemoryRouter>
          <SshGrantGroup agentId={7} agentName="Ops Engineer" />
        </MemoryRouter>
      </TransportProvider>
    </QueryClientProvider>,
  );
};

// Bug: the tick sends only { hours } and the hub answers 400 for a missing level; or a flip drops the timer, loses "no limit", or does not show the level the hub answered. Tier: Medium (user flow over PUT /agents/:id/ssh-access).
test('ticking grants observe, a flip sends the other level with the hours kept, and the choice before a tick is used', async () => {
  const { transport, puts } = fakeHub();
  const user = userEvent.setup();
  renderGroup(transport);

  const tick = await screen.findByRole('checkbox', { name: 'Give Ops Engineer the ssh tool' });
  const observe = screen.getByRole('radio', { name: 'Observe' });
  const admin = screen.getByRole('radio', { name: 'Admin' });
  expect((observe as HTMLInputElement).checked).toBe(true);

  await user.click(tick);
  await waitFor(() => expect(puts).toEqual([{ level: 'observe', hours: 1 }]));
  await waitFor(() => expect(tick.getAttribute('aria-checked')).toBe('true'));

  // a flip is one PUT: the other level, and the whole hours left (at least 1)
  await user.click(admin);
  await waitFor(() => expect(puts.at(-1)).toEqual({ level: 'admin', hours: 1 }));
  await waitFor(() => expect((admin as HTMLInputElement).checked).toBe(true));
  expect((observe as HTMLInputElement).checked).toBe(false);

  await user.click(observe);
  await waitFor(() => expect(puts.at(-1)).toEqual({ level: 'observe', hours: 1 }));
  await waitFor(() => expect((observe as HTMLInputElement).checked).toBe(true));
  expect(puts).toHaveLength(3);
});
