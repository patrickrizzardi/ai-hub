import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import type { ReactElement, ReactNode } from 'react';

import { libraryKeys } from './cache';
import type { SocketLike, Transport } from './http';
import { TransportProvider } from './http';
import { readRowUpdated } from './rowUpdated';
import { useLibrarySocket } from './useLibrarySocket';

const realSetTimeout = globalThis.setTimeout;
let retries: Array<() => void> = [];
let delays: Array<number> = [];

// The hook's retry timer is held here, with the delay it asked for, and fired by hand, so no test
// waits on a real delay.
beforeEach(() => {
  retries = [];
  delays = [];
  globalThis.setTimeout = ((callback: () => void, delay: number) => {
    retries.push(callback);
    delays.push(delay);
    return 0;
  }) as unknown as typeof setTimeout;
});

afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  setSystemTime();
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

// Bug: a change that committed between a fresh page's first read and its socket's first open was never pushed to that page, so a first open that skipped the re-read left the row stale until its next change. Every open re-reads, except the agents and projects lists, which the app shell reads once its own socket is open (a second read of them on every Library, Notes, Artifacts and Projects load was the double read). Tier: Medium (live sync of every library row).
test('a first open re-reads the library but not the lists the shell keeps; a reconnect re-reads them too', () => {
  const kept = [libraryKeys.agents, libraryKeys.projects];
  const others = [libraryKeys.rules, libraryKeys.roles, libraryKeys.agent(3)];
  const readsAgain = (filters: unknown, queryKey: ReadonlyArray<unknown>): boolean => {
    const { predicate } = filters as { predicate?: (query: { queryKey: unknown }) => boolean };
    return predicate === undefined || predicate({ queryKey });
  };

  const first = mountSocket();
  first.sockets[0]?.onopen?.(new Event('open'));
  expect(first.invalidated).toHaveLength(1);
  expect(first.invalidated[0]).toMatchObject({ queryKey: libraryKeys.all });
  expect(kept.map((key) => readsAgain(first.invalidated[0], key))).toEqual([false, false]);
  expect(others.map((key) => readsAgain(first.invalidated[0], key))).toEqual([true, true, true]);
  cleanup();

  const flaky = mountSocket();
  flaky.sockets[0]?.onclose?.(new CloseEvent('close'));
  retries.at(-1)?.();
  flaky.sockets[1]?.onopen?.(new Event('open'));
  expect(flaky.invalidated).toEqual([{ queryKey: libraryKeys.all }]);
});

// Bug: a socket the hub closes as soon as it opens (a rate limit, a refusal) retried every second forever, each open re-reading every query the page shows, because any open reset the delay; or a socket that stayed open for a while waiting the long delay after it drops. Tier: Medium (reconnect of every live page), a bug that shipped.
test('a socket closed as soon as it opens backs off to the cap, and one that stayed open retries at once', () => {
  const realRandom = Math.random;
  Math.random = (): number => 0.5;
  const start = new Date('2026-11-03T12:00:00.000Z');
  setSystemTime(start);
  const { sockets } = mountSocket();
  for (let n = 0; n < 7; n += 1) {
    sockets[n]?.onopen?.(new Event('open'));
    sockets[n]?.onclose?.(new CloseEvent('close'));
    retries.at(-1)?.();
  }
  expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 10_000]);

  sockets[7]?.onopen?.(new Event('open'));
  setSystemTime(new Date(start.getTime() + 5_000));
  sockets[7]?.onclose?.(new CloseEvent('close'));
  expect(delays.at(-1)).toBe(1_000);
  Math.random = realRandom;
});

// Bug: a frame that is not a well-formed rowUpdated reaches the cache and swaps a malformed row in, or a well-formed worktree frame is dropped for its string times. Tier: Medium (untrusted input at the socket boundary).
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
  // a kind whose schema keeps its times as strings (a worktree's) is read whole, not dropped
  const worktree = {
    id: 3,
    projectId: 1,
    kind: 'agent' as const,
    sessionId: null,
    branch: 'agent/cart',
    baseBranch: 'main',
    defaultBranch: 'main',
    path: '/worktrees/x',
    status: 'needsAttention' as const,
    attention: 'It holds 1 uncommitted change.',
    prNumber: 7,
    createdAt: stamp,
    updatedAt: stamp,
    mergedAt: stamp,
    removedAt: null,
  };
  expect(
    readRowUpdated(JSON.stringify({ type: 'rowUpdated', kind: 'worktree', row: worktree })),
  ).toEqual({ type: 'rowUpdated', kind: 'worktree', row: worktree });
});
