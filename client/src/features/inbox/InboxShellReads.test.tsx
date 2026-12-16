import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { agentUpdate, fakeInboxServer, InboxHarness } from './testServer';
import type { InboxServer } from './testServer';

const realSetTimeout = globalThis.setTimeout;
let retries: Array<() => void> = [];

beforeEach(() => {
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
  const server = fakeInboxServer([agentUpdate()]);
  const { transport, reads } = countedTransport(server);
  render(<InboxHarness transport={transport} initialPath="/lessons" />);
  expect(await screen.findByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();
  await server.openSockets();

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
