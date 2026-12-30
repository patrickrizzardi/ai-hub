import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  AgentUsageRow,
  UsageAccounts,
  UsageRange,
  UsageRangeName,
  UsageRows,
} from '@shared/validation/UsageStats';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { AppShell } from '@/app/AppShell';
import { TooltipProvider } from '@/components/ui/Tooltip';

import { SignedInAs } from '../auth/AuthGate';
import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { fakeServer } from '../library/testServer';
import { UsagePage } from './UsagePage';

export const accounts: UsageAccounts = {
  accounts: [
    { id: 1, name: 'Claude', isDefault: true, weekResetsAt: '2036-11-17T00:00:00.000Z' },
    { id: 2, name: 'VPM Solutions', isDefault: false, weekResetsAt: '2036-11-19T18:00:00.000Z' },
  ],
};

export const spread = (avg: number): { avg: number; median: number; p95: number } => ({
  avg,
  median: avg,
  p95: avg * 2,
});

export const rangeOf = (name: UsageRangeName): UsageRange => ({
  name,
  from: '2026-11-09T00:00:00.000Z',
  to: '2026-11-13T15:00:00.000Z',
  previous: { from: '2026-11-02T00:00:00.000Z', to: '2026-11-06T15:00:00.000Z' },
});

export const agentRow = (
  id: number,
  name: string,
  over: Partial<AgentUsageRow> = {},
): AgentUsageRow => ({
  key: String(id),
  name,
  runs: 4,
  tokens: 2_000_000,
  secs: 1_200,
  costMicros: 1_240_000,
  model: 'sonnet',
  effort: 'medium',
  share: 0.4,
  spark: [1, 0, 3],
  tokensPerRun: 500_000,
  secsPerRun: 300,
  reviewer: null,
  ...over,
});

export const agentsLens = (rows: Array<AgentUsageRow>): UsageRows => ({
  lens: 'agents',
  range: rangeOf('week'),
  buckets: { size: 'day', start: '2026-11-09T00:00:00.000Z', count: 3 },
  total: { runs: 12, tokens: 5_000_000, secs: 3_600, costMicros: 3_000_000 },
  noAgent: { runs: 0, tokens: 0, secs: 0, costMicros: 0 },
  rows,
});

export const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const vpmLimits = {
  fiveHour: { percent: 0, resetsAt: null },
  sevenDay: { percent: 11, resetsAt: '2036-11-19T18:00:00.000Z' },
  measuredAt: '2026-11-13T14:55:00.000Z',
};

export const planLimitsAnswer = {
  limits: vpmLimits,
  accounts: [
    {
      id: 1,
      name: 'Claude',
      isDefault: true,
      limits: {
        fiveHour: { percent: 41, resetsAt: null },
        sevenDay: { percent: 46, resetsAt: '2036-11-17T00:00:00.000Z' },
        measuredAt: '2026-11-13T14:50:00.000Z',
      },
    },
    { id: 2, name: 'VPM Solutions', isDefault: false, limits: vpmLimits },
  ],
};

export const usageTransport = (
  answer: (path: string, url: URL) => Response | undefined,
): { readonly transport: Transport; readonly reads: Array<string> } => {
  const library = fakeServer();
  const reads: Array<string> = [];
  const own = (input: string): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    if (path.startsWith('/usage/')) {
      reads.push(`${path}${url.search}`);
    }
    if (path === '/usage/accounts') {
      return answer(path, url) ?? json(accounts);
    }
    if (path === '/plan-limits') {
      return answer(path, url) ?? json(planLimitsAnswer);
    }
    if (path === '/library-changes' || path === '/board/waiting' || path === '/lessons') {
      return json([]);
    }
    return answer(path, url);
  };
  return {
    reads,
    transport: {
      fetch: async (input, init) => {
        await Promise.resolve();
        return own(input) ?? library.transport.fetch(input, init);
      },
      openSocket: (): SocketLike => {
        const socket: SocketLike = {
          onopen: null,
          onmessage: null,
          onclose: null,
          readyState: 1,
          send: () => undefined,
          close: () => undefined,
        };
        queueMicrotask(() => socket.onopen?.(new Event('open')));
        return socket;
      },
    },
  };
};

export const onPhone = async (run: () => Promise<void>): Promise<void> => {
  const original = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({
    matches: query.includes('700px'),
    media: query,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  })) as unknown as typeof globalThis.matchMedia;
  try {
    await run();
  } finally {
    globalThis.matchMedia = original;
  }
};

export const describedBy = (element: HTMLElement): string =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

export const Harness = ({
  transport,
  at = '/usage',
  client: heldClient,
}: {
  readonly transport: Transport;
  readonly at?: string;
  readonly client?: QueryClient;
}): ReactElement => {
  const [ownClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  const client = heldClient ?? ownClient;
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={[at]}>
            <Routes>
              <Route
                element={
                  <SignedInAs user={owner}>
                    <AppShell />
                  </SignedInAs>
                }
              >
                <Route path="/usage" element={<UsagePage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
