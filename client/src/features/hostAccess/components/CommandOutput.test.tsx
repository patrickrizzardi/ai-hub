import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import { MemoryRouter } from 'react-router';

import type { HostCommandView } from '@shared/validation/HostCommand';

import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import { appendCommandOutput, swapCommand } from '../api/cache';
import { CommandOutput } from './CommandOutput';

afterEach(cleanup);

const running: HostCommandView = {
  id: 5,
  sessionId: null,
  agentId: 3,
  level: 'admin',
  serverId: 1,
  grantId: null,
  probe: null,
  command: 'tail -f /var/log/syslog',
  reason: null,
  detached: false,
  status: 'running',
  startedAt: '2026-11-30T09:00:00.000Z',
  finishedAt: null,
  exitCode: null,
  truncated: false,
  eventKind: null,
  requestId: null,
  accessHours: null,
  accessUntil: null,
  accessLevel: null,
  accessAskedUntil: null,
  output: null,
};

// Bug: a running command's row showed "Still running" until it ended, so the owner saw nothing of
// its output while it ran; or a pushed piece that did not follow the text held (one missed) was
// appended anyway and the block showed a patchwork instead of reading the row again. Tier: Medium
// (state shown to the owner over the socket).
test('a running row shows its output as pieces arrive, reads again after a missed piece, and the finished row replaces it', async () => {
  // what GET answers: the hub's output so far, which moves on between reads
  let hubOutput: string | null = null;
  let reads = 0;
  const transport: Transport = {
    openSocket: null,
    fetch: async () => {
      await Promise.resolve();
      reads += 1;
      return new Response(JSON.stringify({ ...running, output: hubOutput }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <MemoryRouter>
          <CommandOutput row={running} now={Date.parse('2026-11-30T09:00:05.000Z')} />
        </MemoryRouter>
      </TransportProvider>
    </QueryClientProvider>,
  );
  expect(
    await screen.findByText(/Still running\. Its output shows here as it arrives/u),
  ).not.toBeNull();

  act(() => appendCommandOutput(client, { id: 5, offset: 0, text: 'one\n' }));
  await waitFor(() => expect(document.querySelector('pre')?.textContent).toBe('one\n'));
  act(() => appendCommandOutput(client, { id: 5, offset: 4, text: 'two\n' }));
  await waitFor(() => expect(document.querySelector('pre')?.textContent).toBe('one\ntwo\n'));

  // a piece at the wrong offset is not appended: the row is read again, and shows what the hub holds
  const readsBefore = reads;
  hubOutput = 'one\ntwo\nthree\nfour\n';
  act(() => appendCommandOutput(client, { id: 5, offset: 13, text: 'four\n' }));
  await waitFor(() =>
    expect(document.querySelector('pre')?.textContent).toBe('one\ntwo\nthree\nfour\n'),
  );
  expect(reads).toBeGreaterThan(readsBefore);

  // the finished row is the source of truth, and a late piece does not touch it
  act(() => swapCommand(client, { ...running, status: 'done', exitCode: 0, output: 'final\n' }));
  await waitFor(() => expect(document.querySelector('pre')?.textContent).toBe('final\n'));
  act(() => appendCommandOutput(client, { id: 5, offset: 6, text: 'late\n' }));
  expect(document.querySelector('pre')?.textContent).toBe('final\n');
});
