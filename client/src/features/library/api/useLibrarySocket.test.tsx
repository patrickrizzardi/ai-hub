import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ReactElement, ReactNode } from 'react';

import { libraryKeys } from './cache';
import type { SocketLike, Transport } from './http';
import { TransportProvider } from './http';
import { readRowUpdated } from './rowUpdated';
import { useLibrarySocket } from './useLibrarySocket';

const realSetTimeout = globalThis.setTimeout;
let retries: Array<() => void> = [];

// The hook's retry timer is held here and fired by hand, so no test waits on a real delay.
beforeEach(() => {
  retries = [];
  globalThis.setTimeout = ((callback: () => void) => {
    retries.push(callback);
    return 0;
  }) as unknown as typeof setTimeout;
});

afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  cleanup();
});

const mountSocket = (): { sockets: Array<SocketLike>; invalidated: Array<unknown> } => {
  const sockets: Array<SocketLike> = [];
  const invalidated: Array<unknown> = [];
  const transport: Transport = {
    fetch: async () => Promise.resolve(new Response(null, { status: 204 })),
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
      return socket;
    },
  };
  const client = new QueryClient();
  client.invalidateQueries = async (filters: unknown): Promise<void> => {
    invalidated.push(filters);
    return Promise.resolve();
  };
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactElement => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  renderHook(() => useLibrarySocket(), { wrapper });
  return { sockets, invalidated };
};

// Bug: the first attempt fails and a retry connects later, and the page skips the re-read, so whatever was pushed in the gap is missed until a reload. Tier: Medium (live sync of every library row).
test('an open after a failed first attempt re-reads the library, and a clean first open does not', () => {
  const clean = mountSocket();
  clean.sockets[0]?.onopen?.(new Event('open'));
  expect(clean.invalidated).toEqual([]);
  cleanup();

  const flaky = mountSocket();
  flaky.sockets[0]?.onclose?.(new CloseEvent('close'));
  retries.at(-1)?.();
  flaky.sockets[1]?.onopen?.(new Event('open'));
  expect(flaky.invalidated).toEqual([{ queryKey: libraryKeys.all }]);
});

// Bug: a frame that is not a well-formed rowUpdated reaches the cache and swaps a malformed row in. Tier: Medium (untrusted input at the socket boundary).
test('only a well-formed rowUpdated frame is read, with its dates left as strings', () => {
  const stamp = '2026-10-29T12:00:00.000Z';
  const role = { id: 1, userId: 1, name: 'engineering', createdAt: stamp, updatedAt: stamp };
  const frame = JSON.stringify({ type: 'rowUpdated', kind: 'role', row: role });

  expect(readRowUpdated(frame)).toEqual({ type: 'rowUpdated', kind: 'role', row: role });
  expect(
    readRowUpdated(JSON.stringify({ type: 'rowUpdated', kind: 'role', row: { id: 1 } })),
  ).toBeNull();
  expect(
    readRowUpdated(JSON.stringify({ type: 'rowUpdated', kind: 'unknown', row: role })),
  ).toBeNull();
  expect(readRowUpdated('not json')).toBeNull();
});
