import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import {
  agentUpdate,
  fakeInboxServerWithSocketsHeldClosed,
  InboxHarness,
  runbookCreate,
} from './testServer';
import type { InboxServer } from './testServer';

const realSetTimeout = globalThis.setTimeout;
const realRandom = Math.random;
let retries: Array<() => void> = [];

beforeEach(() => {
  Math.random = (): number => 0.5;
  retries = [];
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...rest: Array<unknown>) => {
    if (delay === 1_000) {
      retries.push(callback);
      return 0;
    }
    return realSetTimeout(callback, delay, ...rest);
  }) as unknown as typeof setTimeout;
});

afterEach(() => {
  Math.random = realRandom;
  globalThis.setTimeout = realSetTimeout;
  cleanup();
});

const shellReads = [
  '/library-changes?status=pending',
  '/board/waiting',
  '/lessons',
  '/note-cleanups?status=open',
  '/scheduled-runs/inbox?state=open',
  '/plan-limits',
  '/pause-all',
] as const;

const countedTransport = (
  server: InboxServer,
): { transport: InboxServer['transport']; reads: Map<string, number> } => {
  const reads = new Map<string, number>();
  return {
    reads,
    transport: {
      ...server.transport,
      fetch: async (input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          const path = input.replace(/^\/api\/v1/, '');
          reads.set(path, (reads.get(path) ?? 0) + 1);
        }
        return server.transport.fetch(input, init);
      },
    },
  };
};

const focusTheTab = async (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new Event('visibilitychange'));
    await new Promise<void>((resolve) => {
      realSetTimeout(resolve, 0);
    });
  });

test('Medium: every navigation and tab focus re-ran the shell reads, and the shell loaded every decided request to count the pending ones: the shell reads each list once per load and the pending requests only; navigating and focusing read nothing more; a reconnect reads them again', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServerWithSocketsHeldClosed([agentUpdate()]);
  const { transport, reads } = countedTransport(server);
  render(<InboxHarness transport={transport} initialPath="/lessons" />);
  await server.openSockets();
  expect(await screen.findByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();

  for (const path of shellReads) {
    expect([path, reads.get(path)]).toEqual([path, 1]);
  }
  expect(reads.get('/library-changes?status=all')).toBeUndefined();

  await user.click(screen.getByRole('link', { name: 'Inbox, 1 waiting' }));
  expect(await screen.findByRole('listbox', { name: 'Waiting on you' })).toBeDefined();
  await user.click(screen.getByRole('link', { name: 'Lessons' }));
  await user.click(screen.getByRole('link', { name: 'Inbox, 1 waiting' }));
  await focusTheTab();

  expect(reads.get('/library-changes?status=all')).toBe(1);
  for (const path of shellReads) {
    expect([path, reads.get(path)]).toEqual([path, 1]);
  }

  await server.dropSockets();
  for (const retry of retries) {
    retry();
  }
  await server.openSockets();

  expect(await screen.findByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();
  for (const path of [...shellReads, '/library-changes?status=all']) {
    expect([path, reads.get(path)]).toEqual([path, 2]);
  }
});

test('Medium: a change committed between the page load and the socket opening left the shell stale until a reconnect: the first read waits for the open and holds it', async () => {
  const server = fakeInboxServerWithSocketsHeldClosed([agentUpdate()]);
  const { transport, reads } = countedTransport(server);
  render(<InboxHarness transport={transport} initialPath="/lessons" />);
  await screen.findByRole('navigation', { name: 'Sections' });
  expect(reads.get('/library-changes?status=pending')).toBeUndefined();

  server.changes.set(runbookCreate().id, runbookCreate());
  await server.openSockets();

  expect(await screen.findByRole('link', { name: 'Inbox, 2 waiting' })).toBeDefined();
  for (const path of shellReads) {
    expect([path, reads.get(path)]).toEqual([path, 1]);
  }
});

test('Medium: with the socket refused, the shell lists never loaded and the page stayed empty: they are read when the attempt fails', async () => {
  const server = fakeInboxServerWithSocketsHeldClosed([agentUpdate()]);
  render(<InboxHarness transport={server.transport} initialPath="/lessons" />);
  await screen.findByRole('navigation', { name: 'Sections' });
  expect(screen.queryByRole('link', { name: 'Inbox, 1 waiting' })).toBeNull();

  await server.failSocketAttempts();

  expect(await screen.findByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();
});
