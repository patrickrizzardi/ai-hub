import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import type { ProjectPulls, PullRow } from '@shared/validation/PullList';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import type { Project } from '../library/api/types';
import { usePullVerdictSocket } from './api/usePullVerdictSocket';
import { ProjectPullList } from './list/ProjectPullList';

/*
 * The pull list kept live by the hub's pullVerdict pushes, through the real list and the real
 * socket hook, the network mocked at the HTTP boundary and the socket faked. Tier: Medium (a user
 * flow).
 */

const FIRST_HEAD = 'a'.repeat(40);
const NEXT_HEAD = 'b'.repeat(40);

const orchard = { id: 7, name: 'Orchard', githubUrl: 'https://github.com/acme/orchard' } as Project;

const pullRow = (overrides: Partial<PullRow>): PullRow => ({
  number: 43,
  title: 'Calendar export',
  state: 'open',
  draft: false,
  updatedAt: '2026-12-09T10:00:00.000Z',
  endedAt: null,
  headSha: FIRST_HEAD,
  htmlUrl: 'https://github.com/acme/orchard/pull/43',
  headRef: 'feature',
  baseRef: 'main',
  ci: {
    status: 'none',
    passed: 0,
    failed: 0,
    pending: 0,
    skipped: 0,
    headSha: '',
    failedChecks: [],
  },
  syncedAt: '2026-12-24T10:00:00.000Z',
  proof: null,
  holdReason: null,
  openedBy: null,
  verdict: null,
  driveCount: 0,
  ruleSync: null,
  ...overrides,
});

const listOf = (row: PullRow): ProjectPulls => ({
  projectId: 7,
  name: 'Orchard',
  slug: 'acme/orchard',
  state: 'ok',
  error: null,
  closedTruncated: false,
  syncedAt: '2026-12-24T10:00:00.000Z',
  syncFailing: false,
  pulls: [row],
});

const verdictPush = (headSha: string, kind: string): string =>
  JSON.stringify({
    type: 'rowUpdated',
    kind: 'pullVerdict',
    row: {
      projectId: 7,
      prNumber: 43,
      verdict: { kind, headSha, computedAt: '2026-12-09T10:05:00.000Z', onOlderHead: false },
    },
  });

interface Hub {
  readonly transport: Transport;
  readonly listReads: () => number;
  readonly push: (frame: string) => void;
}

// the list answers are served in order, the last one for every read after
const fakeHub = (answers: Array<ProjectPulls>): Hub => {
  let reads = 0;
  const sockets: Array<SocketLike> = [];
  return {
    listReads: () => reads,
    push: (frame) => {
      act(() => {
        sockets.at(-1)?.onmessage?.({ data: frame } as MessageEvent);
      });
    },
    transport: {
      fetch: async (input) => {
        await Promise.resolve();
        if (input !== '/api/v1/projects/7/pulls') {
          return new Response(JSON.stringify({ error: `No fake route for ${input}` }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          });
        }
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        return new Response(JSON.stringify(answer), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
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
        return socket;
      },
    },
  };
};

const LiveList = (): ReactElement => {
  usePullVerdictSocket();
  return <ProjectPullList project={orchard} />;
};

afterEach(cleanup);

// Bug: a verdict the hub computed while nobody had the list open never reaches the open list, or a
// push for a head the list does not hold is painted onto the row of another head.
test('Medium: a pushed verdict appears on the open list, and one for a new head reads the list again instead of marking the old head', async () => {
  const hub = fakeHub([
    listOf(pullRow({})),
    listOf(
      pullRow({
        headSha: NEXT_HEAD,
        verdict: {
          kind: 'wouldAutoMerge',
          headSha: NEXT_HEAD,
          computedAt: '2026-12-09T10:06:00.000Z',
          onOlderHead: false,
        },
      }),
    ),
  ]);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TransportProvider transport={hub.transport}>
        <MemoryRouter>
          <LiveList />
        </MemoryRouter>
      </TransportProvider>
    </QueryClientProvider>,
  );

  const table = await screen.findByRole('table', { name: 'Open pull requests' });
  expect(within(table).getByText('Not judged yet')).toBeDefined();
  expect(hub.listReads()).toBe(1);

  hub.push(verdictPush(FIRST_HEAD, 'needsChief'));
  expect(await within(table).findByText('Needs you')).toBeDefined();
  expect(hub.listReads()).toBe(1);

  hub.push(verdictPush(NEXT_HEAD, 'wouldAutoMerge'));
  expect(await within(table).findByText('Merging')).toBeDefined();
  expect(hub.listReads()).toBe(2);
});

const pullPush = (overrides: Record<string, unknown>): string => {
  const { verdict: _verdict, driveCount: _drives, ruleSync: _sync, ...stored } = pullRow({});
  return JSON.stringify({
    type: 'rowUpdated',
    kind: 'pull',
    row: { projectId: 7, pull: { ...stored, ...overrides } },
  });
};

// Bug: a webhook-fed pull update replaces the whole row and drops the verdict and drive count the
// client holds, or a pull the list does not know yet never appears.
test('Medium: a pushed pull update swapping the row loses its verdict, or paints the old head’s verdict as the new head’s: the verdict stays, marked for an older head once the head moves, and an unknown pull reads the list again', async () => {
  const known = pullRow({
    ci: {
      status: 'pass',
      passed: 7,
      failed: 0,
      pending: 0,
      skipped: 0,
      headSha: FIRST_HEAD,
      failedChecks: [],
    },
    verdict: {
      kind: 'wouldAutoMerge',
      headSha: FIRST_HEAD,
      computedAt: '2026-12-09T10:06:00.000Z',
      onOlderHead: false,
    },
    driveCount: 2,
  });
  const hub = fakeHub([listOf(known)]);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TransportProvider transport={hub.transport}>
        <MemoryRouter>
          <LiveList />
        </MemoryRouter>
      </TransportProvider>
    </QueryClientProvider>,
  );
  const table = await screen.findByRole('table', { name: 'Open pull requests' });
  expect(await within(table).findByText('Merging')).toBeDefined();

  hub.push(pullPush({ title: 'Calendar export, renamed' }));
  expect(await within(table).findByText(/Calendar export, renamed/)).toBeDefined();
  expect(within(table).getByText('Merging')).toBeDefined();

  hub.push(pullPush({ headSha: NEXT_HEAD }));
  expect(await within(table).findByText('Judging new push')).toBeDefined();
  expect(hub.listReads()).toBe(1);

  hub.push(pullPush({ number: 99, title: 'Brand new' }));
  await waitFor(() => expect(hub.listReads()).toBe(2));
});
