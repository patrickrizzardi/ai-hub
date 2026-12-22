import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import * as v from 'valibot';

import type { BrowserAllowedHostView } from '@shared/validation/BrowserAllowedHost';
import { BrowserAllowedHostInputSchema } from '@shared/validation/BrowserAllowedHost';

import { TransportProvider } from '../library/api/http';
import { BrowserHosts } from './components/BrowserHosts';

afterEach(cleanup);

const stamp = '2026-12-22T12:00:00.000Z';
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fakeHub = (): {
  readonly requests: Array<string>;
  readonly answer: (url: string, init?: RequestInit) => Response;
} => {
  const rows: Array<BrowserAllowedHostView> = [
    {
      id: 1,
      projectId: 2,
      host: 'dev.talodeals.com',
      port: 443,
      createdAt: stamp,
      updatedAt: stamp,
    },
  ];
  let nextId = 2;
  const requests: Array<string> = [];
  const hostOf = (text: string): { host: string; port: number } | null => {
    const [host = '', port] = text.trim().split(':');
    return host.includes('.') && !host.includes(' ')
      ? { host, port: port === undefined ? 443 : Number(port) }
      : null;
  };
  const answer = (url: string, init?: RequestInit): Response => {
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url}`);
    const id = Number(url.split('/').at(-1));
    const sent: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    if (method === 'GET') {
      return json(rows);
    }
    if (method === 'DELETE') {
      rows.splice(
        rows.findIndex((row) => row.id === id),
        1,
      );
      return new Response(null, { status: 204 });
    }
    const entry = hostOf(v.parse(BrowserAllowedHostInputSchema, sent).host);
    if (entry === null) {
      return json(
        {
          error: 'Invalid input',
          issues: [{ path: 'host', message: 'Not a host name, such as dev.example.com' }],
        },
        400,
      );
    }
    if (rows.some((row) => row.host === entry.host && row.port === entry.port && row.id !== id)) {
      return json({ error: `${entry.host}:${entry.port} is already on this project's list` }, 409);
    }
    if (method === 'POST') {
      const row = { id: nextId++, projectId: 2, ...entry, createdAt: stamp, updatedAt: stamp };
      rows.push(row);
      return json(row, 201);
    }
    const row = rows.find((existing) => existing.id === id);
    Object.assign(row ?? {}, entry);
    return json(row);
  };
  return { requests, answer };
};

test('Medium: an outside host added, edited or deleted always shows in the list and a refusal’s reason is never lost', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TransportProvider
        transport={{
          fetch: async (url, init) => Promise.resolve(hub.answer(url.replace('/api/v1', ''), init)),
          openSocket: null,
        }}
      >
        <BrowserHosts projectId={2} projectName="Deals" />
      </TransportProvider>
    </QueryClientProvider>,
  );
  const list = await screen.findByRole('list', { name: 'Outside hosts of Deals' });
  expect(within(list).getByText('dev.talodeals.com')).toBeDefined();

  const field = screen.getByRole('textbox', { name: 'Add an outside host' });
  expect(field.getAttribute('placeholder')).toBe('*.talodeals.com');

  await user.type(field, '*.talodeals.com');
  await user.click(screen.getByRole('button', { name: 'Add host' }));
  expect(await within(list).findByText('*.talodeals.com')).toBeDefined();

  await user.type(field, 'dev.talodeals.com');
  await user.click(screen.getByRole('button', { name: 'Add host' }));
  expect((await screen.findByRole('alert')).textContent).toContain('already on this project');
  expect((field as HTMLInputElement).value).toBe('dev.talodeals.com');

  await user.clear(field);
  await user.type(field, 'nonsense');
  await user.click(screen.getByRole('button', { name: 'Add host' }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Not a host name, such as dev.example.com',
  );
  expect(within(list).queryByText('nonsense')).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Edit dev.talodeals.com' }));
  const editor = screen.getByRole('textbox', { name: 'Host for dev.talodeals.com' });
  await user.clear(editor);
  await user.type(editor, 'staging.talodeals.com:8443{Enter}');
  expect(await within(list).findByText('staging.talodeals.com:8443')).toBeDefined();
  expect(within(list).queryByText('dev.talodeals.com')).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Remove staging.talodeals.com:8443' }));
  await within(list).findByText('*.talodeals.com');
  expect(within(list).queryByText('staging.talodeals.com:8443')).toBeNull();
  expect(hub.requests).toContain('DELETE /projects/2/browser-hosts/1');
});
