import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { UsageAccounts } from '@shared/validation/UsageStats';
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

/*
 * What the Usage page's flow tests share: two accounts, the plan-limit meters the app shell reads, a
 * transport that answers the page's own reads and leaves the shell's to the library's fake server,
 * and the page rendered in the app shell at an address.
 */

// Claude is the default; VPM Solutions ran a little this week and nothing today.
export const accounts: UsageAccounts = {
  accounts: [
    { id: 1, name: 'Claude', isDefault: true, weekResetsAt: '2026-11-16T00:00:00.000Z' },
    { id: 2, name: 'VPM Solutions', isDefault: false, weekResetsAt: '2026-11-18T18:00:00.000Z' },
  ],
};

export const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Each account's live figures; VPM Solutions reported last, so the newest report is its own.
const vpmLimits = {
  fiveHour: { percent: 0, resetsAt: null },
  sevenDay: { percent: 11, resetsAt: '2026-11-18T18:00:00.000Z' },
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
        sevenDay: { percent: 46, resetsAt: '2026-11-16T00:00:00.000Z' },
        measuredAt: '2026-11-13T14:50:00.000Z',
      },
    },
    { id: 2, name: 'VPM Solutions', isDefault: false, limits: vpmLimits },
  ],
};

/**
 * A transport that answers what `answer` does (its own reads of the page) and the shell's reads
 * (the plan meters, the Inbox's counts: nothing waits); every read of /usage/ is recorded in `reads`.
 */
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
      return json(accounts);
    }
    if (path === '/plan-limits') {
      return json(planLimitsAnswer);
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
      openSocket: (): SocketLike => ({
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: () => undefined,
        close: () => undefined,
      }),
    },
  };
};

export const Harness = ({
  transport,
  at = '/usage',
}: {
  readonly transport: Transport;
  readonly at?: string;
}): ReactElement => {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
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
