import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import * as v from 'valibot';

import type { BackupView } from '@shared/validation/Backup';
import { BackupPatchSchema } from '@shared/validation/Backup';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { SettingsLayout } from '../settings/SettingsLayout';
import { useBackupSocket } from './api/useBackupSocket';
import { BackupBanner } from './banner/BackupBanner';
import { useBackupBanner } from './banner/useBackupBanner';
import { BackupPage } from './BackupPage';

/*
 * A small in-memory hub for the Backups page's flow tests. The network is mocked at the HTTP
 * boundary: GET and PATCH /backup answer as shared/validation/Backup.ts describes. A PATCH is
 * judged by the hub's own schema and refused with the 400 `issues` the hub sends; the two keys go in
 * and never come back (the view holds only `accessKeyIdSet` and `secretAccessKeySet`); and a
 * caller who is not the admin gets 403 `{ error: 'Not allowed' }` from every route.
 */

export const backupView = (over: Partial<BackupView> = {}): BackupView => ({
  endpointUrl: null,
  region: null,
  bucket: null,
  keyPrefix: '',
  accessKeyIdSet: false,
  secretAccessKeySet: false,
  runTime: '03:00',
  retentionDays: 14,
  configured: false,
  runsInThisEnvironment: true,
  status: {
    state: 'never',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    sizeBytes: null,
    bytesUploaded: null,
    lastSuccessSizeBytes: null,
    lastSuccessDurationMs: null,
    error: null,
    objectKey: null,
  },
  updatedAt: '2026-11-30T12:00:00.000Z',
  ...over,
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface FakeBackupHub {
  readonly transport: Transport;
  readonly patches: Array<unknown>;
  /** The sockets the page opened, so a test can push a frame down one. */
  readonly sockets: Array<SocketLike>;
  /** Pushes a rowUpdated frame for the backup to every open socket. */
  readonly push: (view: BackupView) => void;
}

/** The hub with `seed` stored; `admin` false makes it answer 403 to everything, as it does for anyone else. */
export const fakeBackupHub = (
  seed: BackupView = backupView(),
  { admin = true }: { readonly admin?: boolean } = {},
): FakeBackupHub => {
  let stored = seed;
  const patches: Array<unknown> = [];
  const sockets: Array<SocketLike> = [];
  const apply = (body: unknown): Response => {
    patches.push(body);
    const parsed = v.safeParse(BackupPatchSchema, body);
    if (!parsed.success) {
      const issues = parsed.issues.map((issue) => ({
        path: v.getDotPath(issue) ?? '',
        message: issue.message,
      }));
      return json({ error: 'Invalid input', issues }, 400);
    }
    const { accessKeyId, secretAccessKey, ...fields } = parsed.output;
    stored = {
      ...stored,
      ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
      ...(accessKeyId === undefined ? {} : { accessKeyIdSet: accessKeyId !== null }),
      ...(secretAccessKey === undefined ? {} : { secretAccessKeySet: secretAccessKey !== null }),
    };
    return json(stored);
  };
  const transport: Transport = {
    fetch: async (input, init) => {
      await Promise.resolve();
      const path = input.replace(/^\/api\/v1/, '');
      if (!path.startsWith('/backup')) {
        return json({ error: 'No fake route' }, 404);
      }
      if (!admin) {
        return json({ error: 'Not allowed' }, 403);
      }
      if ((init?.method ?? 'GET') === 'GET') {
        return json(stored);
      }
      return apply(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
    },
    openSocket: () => {
      const socket: SocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: () => undefined,
        close: () => undefined,
      };
      sockets.push(socket);
      queueMicrotask(() => socket.onopen?.(new Event('open')));
      return socket;
    },
  };
  return {
    transport,
    patches,
    sockets,
    push: (view) => {
      for (const socket of sockets) {
        socket.onmessage?.(
          new MessageEvent('message', {
            data: JSON.stringify({ type: 'rowUpdated', kind: 'backup', row: view }),
          }),
        );
      }
    },
  };
};

const SocketMount = (): null => {
  useBackupSocket();
  return null;
};

// what the app shell does with the banner: a row above the page for the admin, nothing for anyone else
const BannerMount = (): ReactElement | null => {
  const banner = useBackupBanner();
  return banner === null ? null : <BackupBanner state={banner} />;
};

/** Settings with its sidebar, open at `path`, wired to `transport` with the backup socket and banner the app shell holds. */
export const BackupHarness = ({
  transport,
  path = '/settings/backups',
}: {
  readonly transport: Transport;
  readonly path?: string;
}): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <SocketMount />
        <MemoryRouter initialEntries={[path]}>
          <BannerMount />
          <Routes>
            <Route path="settings" element={<SettingsLayout />}>
              <Route path="backups" element={<BackupPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </TransportProvider>
    </QueryClientProvider>
  );
};
