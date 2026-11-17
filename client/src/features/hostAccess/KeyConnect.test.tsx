import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { ServerConnection, ServerView } from '@shared/validation/Server';

import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { KeyDialog } from './components/KeyDialog';

afterEach(cleanup);

const offeredFingerprint = 'SHA256:3fJk9QwLm2Xv8RtY1aBnC7dE4pZs0HuG6oKi5MeWqTy';
const stamp = '2026-11-14T09:00:00.000Z';

const serverView = (over: Partial<ServerView> = {}): ServerView => ({
  id: 7,
  name: 'web-2',
  host: 'web2.example.net',
  port: 22,
  sshUser: 'deploy',
  hasKey: true,
  keyFingerprint: 'SHA256:q8Xb1fKzNnYw4rTt0aPcD6eVuHg2LsJm9oIi3BxAk7M',
  hostKey: null,
  hostKeyConfirmedAt: null,
  hostKeyChangedAt: null,
  riskAcknowledgedAt: null,
  loginUid: null,
  loginUidCheckedAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

interface Hub {
  readonly transport: Transport;
  readonly requests: Array<{ method: string; path: string; body: unknown }>;
}

/** A hub answering the two routes of the flow, with the network mocked at the injected fetch. */
const fakeHub = ({
  keySet,
  confirm,
}: {
  readonly keySet: { connection: ServerConnection | null; offered: boolean };
  readonly confirm?: ServerConnection;
}): Hub => {
  const requests: Hub['requests'] = [];
  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const transport: Transport = {
    openSocket: null,
    fetch: async (input, init) => {
      await Promise.resolve();
      const path = new URL(input, 'http://localhost').pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      requests.push({
        method,
        path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (method === 'PUT' && path === '/servers/7/key') {
        return json({
          ...serverView(),
          connection: keySet.connection,
          hostKeyOffer: keySet.offered
            ? { fingerprint: offeredFingerprint, keyType: 'ed25519' }
            : null,
        });
      }
      if (method === 'POST' && path === '/servers/7/host-key/confirm' && confirm !== undefined) {
        return json({
          ...serverView({ hostKeyConfirmedAt: stamp }),
          connection: confirm,
        });
      }
      return json({ error: `No fake route for ${method} ${path}` });
    },
  };
  return { transport, requests };
};

const Harness = ({ hub }: { readonly hub: Hub }): ReactElement => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={hub.transport}>
          <KeyDialog
            server={serverView({ hasKey: false, keyFingerprint: null })}
            onClose={() => undefined}
            onSaved={() => undefined}
          />
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};

const privateKeyText =
  '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----';

const setTheKey = async (hub: Hub): Promise<HTMLElement> => {
  const user = userEvent.setup({ delay: null });
  render(<Harness hub={hub} />);
  const dialog = await screen.findByRole('dialog', { name: 'Set key for web-2' });
  await user.click(within(dialog).getByRole('textbox', { name: 'Private key' }));
  await user.paste(privateKeyText);
  await user.click(within(dialog).getByRole('button', { name: 'Set key' }));
  return dialog;
};

// Bug: Set key saves the key but the dialog closes on it, or shows no login result, or leaves a
// second "Test connection" click to find out; the result names the wrong user or uid.
// Tier: Medium (the flow of the Set key dialog).
test('with the host key confirmed, Set key shows the login in the same dialog', async () => {
  const hub = fakeHub({
    keySet: { connection: { ok: true, uid: 1001, root: false }, offered: false },
  });
  const dialog = await setTheKey(hub);

  expect(await within(dialog).findByText('Connected as deploy (uid 1001)')).toBeDefined();
  expect(within(dialog).getByText('Key saved')).toBeDefined();
  expect(within(dialog).queryByRole('button', { name: /confirm and connect/i })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: /test connection/i })).toBeNull();
  expect(hub.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    'PUT /servers/7/key',
  ]);
  expect(hub.requests[0]?.body).toEqual({ privateKey: privateKeyText });
});

// Bug: the offered host key is pinned without the user's click (or the click does not send the
// fingerprint that was shown), or the result of the login after it is never shown.
// Tier: Medium.
test('without a confirmed host key, Set key offers it and Confirm and connect pins it and logs in', async () => {
  const hub = fakeHub({
    keySet: { connection: null, offered: true },
    confirm: { ok: true, uid: 1001, root: false },
  });
  const user = userEvent.setup({ delay: null });
  const dialog = await setTheKey(hub);

  expect(await within(dialog).findByText(/ED25519 SHA256:3fJk9/)).toBeDefined();
  expect(within(dialog).getByText('Key saved')).toBeDefined();
  expect(within(dialog).queryByText(/Connected as/)).toBeNull();
  expect(hub.requests).toHaveLength(1);

  await user.click(within(dialog).getByRole('button', { name: 'Confirm and connect' }));

  expect(await within(dialog).findByText('Connected as deploy (uid 1001)')).toBeDefined();
  expect(within(dialog).queryByRole('button', { name: 'Confirm and connect' })).toBeNull();
  expect(hub.requests[1]).toEqual({
    method: 'POST',
    path: '/servers/7/host-key/confirm',
    body: { fingerprint: offeredFingerprint },
  });
});

// Bug: a failed login is shown as a thrown error (or not at all), or hides that the key was saved.
// Tier: Medium.
test('a failed login is named in words and the key still shows as saved', async () => {
  const hub = fakeHub({
    keySet: {
      connection: {
        ok: false,
        kind: 'refused',
        message: 'The server refused the login: Permission denied (publickey)',
      },
      offered: false,
    },
  });
  const dialog = await setTheKey(hub);

  const alert = await within(dialog).findByRole('alert');
  expect(alert.textContent).toContain('Login refused.');
  expect(alert.textContent).toContain('Permission denied (publickey)');
  expect(within(dialog).getByText('Key saved')).toBeDefined();
  expect(within(dialog).queryByText(/Connected as/)).toBeNull();
});

// Bug: a uid 0 login blocks, or passes without the root advice.
// Tier: Medium.
test('a root login shows the non-root advice and the connection stands', async () => {
  const hub = fakeHub({
    keySet: { connection: { ok: true, uid: 0, root: true }, offered: false },
  });
  await setTheKey(hub);

  const advice = await screen.findByRole('dialog', {
    name: 'Use a non-root user with the least privileges',
  });
  expect(advice).toBeDefined();
  expect(screen.getByText('Connected as deploy (uid 0)')).toBeDefined();
});
