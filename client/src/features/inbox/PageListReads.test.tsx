import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { useMe } from '../auth/api/session';
import { makeLibrary } from '../library/testServer';
import { useAgents, useProjects } from '../library/api/queries';
import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { useLessonReviews } from '../lessons/api/queries';
import { useSuggestions } from '../lessons/api/suggestionQueries';
import { useRunningWindow } from '../sessions/api/boundedReads';
import { useSessions } from '../sessions/api/queries';
import { sessionEntry } from '../sessions/testServer';
import { fakeSocketHub } from './fakeSocketHub';
import { useInboxSocket } from './api/useInboxSocket';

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

const library = makeLibrary();
const projectPaths = {
  '/agents': library.agents,
  '/projects': library.projects,
  '/sessions?topLevel=true': [],
  '/sessions?running=true&sinceMinutes=30': [],
  '/hub-suggestions': [],
  '/lesson-reviews': {
    now: '2026-12-24T12:00:00.000Z',
    stuckAfterMs: 86_400_000,
    groups: {
      toDecide: [],
      reviewStuck: [],
      reviewBeingWritten: [],
      closedNeverReviewed: [],
      allDecided: [],
    },
  },
  '/auth/me': { user: { id: 1, name: 'Grace Hopper', email: 'grace@example.com' } },
} as const;

const listPaths = Object.keys(projectPaths);

const countingTransport = (
  hub: ReturnType<typeof fakeSocketHub>,
): { transport: Transport; reads: Map<string, number> } => {
  const reads = new Map<string, number>();
  return {
    reads,
    transport: {
      openSocket: hub.openSocket,
      fetch: async (input) => {
        const path = input.replace(/^\/api\/v1/, '');
        reads.set(path, (reads.get(path) ?? 0) + 1);
        const body = (projectPaths as Record<string, unknown>)[path];
        await Promise.resolve();
        return new Response(JSON.stringify(body ?? {}), {
          status: body === undefined ? 404 : 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };
};

const PageLists = (): ReactElement => {
  const agents = useAgents().data;
  const projects = useProjects().data;
  const sessions = useSessions().data;
  const runningSessions = useRunningWindow().data;
  const suggestions = useSuggestions().data;
  const plans = useLessonReviews().data;
  const me = useMe().data;
  return (
    <p aria-label="Page lists">
      {[agents, projects, sessions, runningSessions, suggestions, plans, me].every(
        (list) => list !== undefined,
      )
        ? `loaded: ${agents?.map((agent) => agent.name).join(', ')}; ${sessions?.length ?? 0} sessions`
        : 'loading'}
    </p>
  );
};

const Shell = (): ReactElement => {
  useInboxSocket();
  const [pageOpen, setPageOpen] = useState(true);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setPageOpen((open) => !open);
        }}
      >
        Toggle page
      </button>
      {pageOpen ? <PageLists /> : null}
    </>
  );
};

const mount = (): ReturnType<typeof countingTransport> & {
  hub: ReturnType<typeof fakeSocketHub>;
} => {
  const hub = fakeSocketHub(true);
  const counted = countingTransport(hub);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TransportProvider transport={counted.transport}>
        <Shell />
      </TransportProvider>
    </QueryClientProvider>,
  );
  return { ...counted, hub };
};

const focusTheTab = async (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new Event('visibilitychange'));
    await new Promise<void>((resolve) => {
      realSetTimeout(resolve, 0);
    });
  });

const expectReads = (reads: Map<string, number>, times: number): void => {
  for (const path of listPaths) {
    expect([path, reads.get(path)]).toEqual([path, times]);
  }
};

test('Medium: agents, sessions, projects, board reviews, hub suggestions and auth/me were re-read on every tab focus and remount: they are read once after the socket opens, pushes land with no read, and a reconnect reads them again', async () => {
  const user = userEvent.setup({ delay: null });
  const { reads, hub } = mount();
  await screen.findByText('loading');
  expect(reads.size).toBe(1);
  expect(reads.get('/auth/me')).toBe(1);

  await hub.openSockets();
  expect(await screen.findByText(/^loaded: executor, recon, planner/)).toBeDefined();
  expectReads(reads, 1);

  await user.click(screen.getByRole('button', { name: 'Toggle page' }));
  await user.click(screen.getByRole('button', { name: 'Toggle page' }));
  await focusTheTab();
  expect(await screen.findByText(/^loaded:/)).toBeDefined();
  expectReads(reads, 1);

  const [executor] = library.agents;
  await hub.push({
    type: 'rowUpdated',
    kind: 'agent',
    row: { ...executor, name: 'renamed', updatedAt: '2099-01-01T00:00:00.000Z' },
  });
  await hub.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry('00000000-0000-4000-8000-000000000001'),
  });
  expect(await screen.findByText(/^loaded: renamed, recon, planner; 1 sessions/)).toBeDefined();
  expectReads(reads, 1);

  await hub.dropSockets();
  for (const retry of retries) {
    retry();
  }
  await hub.openSockets();
  await screen.findByText(/^loaded:/);
  expectReads(reads, 2);
});

test('Medium: a change committed between the page load and the socket opening left the lists stale: nothing is read until the socket is open', async () => {
  const { reads, hub } = mount();
  await screen.findByText('loading');
  for (const path of listPaths.filter((listed) => listed !== '/auth/me')) {
    expect([path, reads.get(path)]).toEqual([path, undefined]);
  }

  await hub.openSockets();
  await screen.findByText(/^loaded:/);
  expectReads(reads, 1);
});
