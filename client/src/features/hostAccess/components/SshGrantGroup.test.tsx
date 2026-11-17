import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import { MemoryRouter } from 'react-router';

import type { SshAccessPut, SshUntil } from '@shared/validation/SshAccess';

import { makeTask } from '../../board/fixtures';
import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import type { SshAccess } from '../api/types';
import { SshGrantGroup } from './SshGrantGroup';

afterEach(cleanup);

const HOUR = 3_600_000;

// A base as the hub answers a PUT: only an hours timer has an expiresAt.
const baseOf = (id: number, level: SshAccess['level'], until: SshUntil): SshAccess => {
  const now = Date.now();
  return {
    id,
    agentId: 7,
    kind: 'base',
    level,
    until,
    expiresAt: until.kind === 'hours' ? new Date(now + until.hours * HOUR).toISOString() : null,
    createdAt: new Date(now).toISOString(),
    revokedAt: null,
  };
};

/**
 * The agent's ssh-access routes over the injected fetch, as the server answers them: a PUT with no
 * live base and no level is a 400, a PUT replaces the base (keeping its level when none is sent), a
 * card that is already done is a 409, and every PUT body is kept. The board lists two open cards.
 */
const fakeHub = (): { transport: Transport; puts: Array<SshAccessPut> } => {
  let base: SshAccess | null = null;
  const puts: Array<SshAccessPut> = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  // the reads that never change
  const reads: Record<string, unknown> = {
    '/board': {
      plans: [],
      tasks: [
        makeTask(12, { title: 'Rotate staging certs', status: 'inProgress' }),
        makeTask(13, { title: 'Drain old nodes', status: 'queued' }),
      ],
      todos: [],
    },
    '/server-settings': { sshEnabled: true, updatedAt: null },
    '/servers': [{ id: 1 }],
    '/agents/7/ssh-request-setting': {
      agentId: 7,
      canAsk: true,
      optedOutAt: null,
      unavailable: null,
      withdrawnRequestIds: [],
    },
  };
  const put = (body: SshAccessPut): Response => {
    puts.push(body);
    const level = body.level ?? base?.level;
    if (level === undefined) {
      return json({ error: 'Invalid request', issues: [{ path: 'level' }] }, 400);
    }
    if (body.until === undefined) {
      return json({ error: 'Invalid request', issues: [{ path: 'until' }] }, 400);
    }
    if (body.until.kind === 'task' && body.until.taskId === 13) {
      return json({ error: 'The card is already done, so access would end at once' }, 409);
    }
    base = baseOf(puts.length, level, body.until);
    return json(base);
  };
  const transport: Transport = {
    openSocket: null,
    fetch: async (input, init) => {
      await Promise.resolve();
      const path = new URL(input, 'http://localhost').pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      if (method === 'GET' && path === '/agents/7/ssh-access') {
        return json({ base, layer: null });
      }
      if (method === 'GET' && path in reads) {
        return json(reads[path]);
      }
      if (method === 'PUT' && path === '/agents/7/ssh-access' && typeof init?.body === 'string') {
        return put(JSON.parse(init.body) as SshAccessPut);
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

// Bug: the tick sends only { until } and the hub answers 400 for a missing level; or a flip drops the timer, loses "no limit" or a card timer, or does not show the level the hub answered; or a card timer is not sent or its refusal is hidden. Tier: Medium (user flow over PUT /agents/:id/ssh-access).
test('ticking grants observe, a flip sends the other level with the timer kept, and a card timer is picked, kept on a flip and refused in place', async () => {
  const { transport, puts } = fakeHub();
  const user = userEvent.setup();
  renderGroup(transport);

  const tick = await screen.findByRole('checkbox', { name: 'Give Ops Engineer the ssh tool' });
  const observe = screen.getByRole('radio', { name: 'Observe' });
  const admin = screen.getByRole('radio', { name: 'Admin' });
  expect((observe as HTMLInputElement).checked).toBe(true);

  await user.click(tick);
  await waitFor(() =>
    expect(puts).toEqual([{ level: 'observe', until: { kind: 'hours', hours: 1 } }]),
  );
  await waitFor(() => expect(tick.getAttribute('aria-checked')).toBe('true'));

  // a flip is one PUT: the other level, and the whole hours left (at least 1)
  await user.click(admin);
  await waitFor(() =>
    expect(puts.at(-1)).toEqual({ level: 'admin', until: { kind: 'hours', hours: 1 } }),
  );
  await waitFor(() => expect((admin as HTMLInputElement).checked).toBe(true));
  expect((observe as HTMLInputElement).checked).toBe(false);

  await user.click(observe);
  await waitFor(() =>
    expect(puts.at(-1)).toEqual({ level: 'observe', until: { kind: 'hours', hours: 1 } }),
  );
  await waitFor(() => expect((observe as HTMLInputElement).checked).toBe(true));
  expect(puts).toHaveLength(3);

  // the timer: until a card is done, picked from the open cards; the line says what it waits on
  await user.click(screen.getByRole('button', { name: 'Timer: For 1 hour' }));
  await user.click(screen.getByRole('radio', { name: /Until a card is done/ }));
  await user.selectOptions(await screen.findByRole('combobox', { name: 'Card' }), '12');
  await user.click(screen.getByRole('button', { name: 'Set timer' }));
  await waitFor(() =>
    expect(puts.at(-1)).toEqual({ level: 'observe', until: { kind: 'task', taskId: 12 } }),
  );
  expect(await screen.findByText(/card #12 Rotate staging certs/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Timer: Until card #12 done' })).toBeTruthy();

  // a flip keeps the card as the `until`
  await user.click(admin);
  await waitFor(() =>
    expect(puts.at(-1)).toEqual({ level: 'admin', until: { kind: 'task', taskId: 12 } }),
  );
  await waitFor(() => expect((admin as HTMLInputElement).checked).toBe(true));

  // the hub's 409 shows in place and the grant stays as it was
  await user.click(screen.getByRole('button', { name: 'Timer: Until card #12 done' }));
  await user.click(screen.getByRole('radio', { name: /Until a card is done/ }));
  await user.selectOptions(await screen.findByRole('combobox', { name: 'Card' }), '13');
  await user.click(screen.getByRole('button', { name: 'Set timer' }));
  expect((await screen.findByRole('alert')).textContent).toContain('The card is already done');
  expect(screen.getByRole('button', { name: 'Timer: Until card #12 done' })).toBeTruthy();
});
