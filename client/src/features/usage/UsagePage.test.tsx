import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type {
  AgentUsageDetail,
  AgentUsageRow,
  UsageRangeName,
  UsageRows,
  UsageSummary,
} from '@shared/validation/UsageStats';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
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

afterEach(cleanup);

/*
 * The Usage page's flow, with the network mocked at the HTTP boundary: the injected fetch answers
 * GET /usage/summary, /usage/rows and /usage/agents/:id as server/transport/http/usageStats.ts does,
 * on a small world whose figures differ by range, and records each request's query. The page is
 * rendered in the app shell, which reads the plan meters and the Inbox's counts.
 */

const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const agentRow = (id: number, name: string, over: Partial<AgentUsageRow> = {}): AgentUsageRow => ({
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

const weekRows: Array<AgentUsageRow> = [
  agentRow(1, 'executor', { model: 'opus', tokens: 3_000_000, share: 0.6 }),
  agentRow(2, 'code-reviewer', {
    runs: 6,
    tokens: 1_500_000,
    tokensPerRun: 250_000,
    reviewer: { findings: 12, finished: 5, perRun: 2.4, foundAny: 0.8, rounds: 1.5 },
  }),
  agentRow(3, 'security', {
    model: 'opus',
    runs: 2,
    tokens: 500_000,
    reviewer: { findings: 1, finished: 2, perRun: 0.5, foundAny: 0.5, rounds: 1 },
  }),
];

const todayRows: Array<AgentUsageRow> = [agentRow(1, 'executor', { runs: 1, tokens: 90_000 })];

const rangeOf = (name: UsageRangeName): UsageSummary['range'] => ({
  name,
  from: '2026-11-09T00:00:00.000Z',
  to: '2026-11-13T15:00:00.000Z',
  previous: { from: '2026-11-02T00:00:00.000Z', to: '2026-11-06T15:00:00.000Z' },
});

const summaryOf = (range: UsageRangeName, per: TokensPerPercent): UsageSummary => ({
  range: rangeOf(range),
  fiveHour: { percent: 41, resetsAt: null, measuredAt: '2026-11-13T14:50:00.000Z', pace: 64 },
  sevenDay: {
    percent: 46,
    resetsAt: '2026-11-16T00:00:00.000Z',
    measuredAt: '2026-11-13T14:50:00.000Z',
    pace: 70,
  },
  perPercent: per,
  reports: [],
  tiles: {
    tokens: { value: range === 'today' ? 90_000 : 5_000_000, previous: 4_000_000 },
    secs: { value: 3_600, previous: 3_000 },
    runs: { value: 12, previous: 10 },
    findings: { value: 13, previous: 9 },
    reviews: { value: 7, previous: 6 },
  },
  weekly: {
    start: '2026-11-09T00:00:00.000Z',
    current: [
      { hour: 0, tokens: 0 },
      { hour: 87, tokens: 5_000_000 },
    ],
    previous: [
      { hour: 0, tokens: 0 },
      { hour: 168, tokens: 9_000_000 },
    ],
  },
});

const reviewerDetail: AgentUsageDetail = {
  range: rangeOf('week'),
  agent: { id: 2, name: 'code-reviewer', model: 'sonnet', effort: 'medium' },
  row: weekRows[1] ?? null,
  breakdown: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, thinking: 1 },
  runs: [
    {
      sessionId: 's-2',
      at: '2026-11-13T10:00:00.000Z',
      tokens: 260_000,
      secs: 240,
      live: false,
      chat: { sessionId: 's-root', title: null },
      task: { id: 7, title: 'Save returns the full row' },
      verification: { round: 2, verdict: 'fail', findings: 3 },
    },
  ],
  moreRuns: 0,
  findings: [{ text: 'Missing await on a db call', count: 4 }],
};

const fakeUsage = (
  per: TokensPerPercent,
): { readonly transport: Transport; readonly reads: Array<string> } => {
  const library = fakeServer();
  const reads: Array<string> = [];
  const answer = (input: string): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const range = (url.searchParams.get('range') ?? 'week') as UsageRangeName;
    if (path.startsWith('/usage/')) {
      reads.push(`${path}${url.search}`);
    }
    if (path === '/usage/summary') {
      return json(summaryOf(range, per));
    }
    if (path === '/usage/rows') {
      const lens = url.searchParams.get('lens');
      const total = { runs: 12, tokens: 5_000_000, secs: 3_600, costMicros: 3_000_000 };
      const rows: UsageRows =
        lens === 'agents'
          ? {
              lens: 'agents',
              range: rangeOf(range),
              buckets: { size: 'day', start: '2026-11-09T00:00:00.000Z', count: 3 },
              total,
              noAgent: { runs: 0, tokens: 0, secs: 0, costMicros: 0 },
              rows: range === 'today' ? todayRows : weekRows,
            }
          : { lens: 'chats', range: rangeOf(range), total, outside: total, rows: [] };
      return json(rows);
    }
    if (path === '/usage/agents/2') {
      return json(reviewerDetail);
    }
    if (path === '/plan-limits') {
      return json({
        limits: {
          fiveHour: { percent: 41, resetsAt: null },
          sevenDay: { percent: 46, resetsAt: '2026-11-16T00:00:00.000Z' },
          measuredAt: '2026-11-13T14:50:00.000Z',
        },
        accounts: [],
      });
    }
    // the shell's other reads: nothing waits in the Inbox
    if (path === '/library-changes' || path === '/board/waiting' || path === '/lessons') {
      return json([]);
    }
    return undefined;
  };
  return {
    reads,
    transport: {
      fetch: async (input, init) => {
        await Promise.resolve();
        return answer(input) ?? library.transport.fetch(input, init);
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

const Harness = ({ transport }: { readonly transport: Transport }): ReactElement => {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={['/usage']}>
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

const calibrated: TokensPerPercent = {
  state: 'calibrated',
  tokensPer1: 1_000_000,
  spread: 200_000,
  reports: 6,
  needed: 5,
};

// Medium tier (the Agents lens's flow). Catches: the page not reading the summary and rows with
// the browser's time zone, a range change not reading again, a row not opening the agent's detail
// (its runs and findings), Escape not returning to the estimate's panel, the header showing a
// percentage other than the top bar's live one.
test('the Agents lens loads, a range change reads again, and a row opens its detail', async () => {
  const server = fakeUsage(calibrated);
  const user = userEvent.setup();
  render(<Harness transport={server.transport} />);

  const nav = screen.getByRole('navigation', { name: 'Sections' });
  expect(within(nav).getByRole('link', { name: 'Usage' }).getAttribute('aria-current')).toBe(
    'page',
  );
  expect(await screen.findByRole('row', { name: 'code-reviewer, open details' })).toBeTruthy();
  const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(server.reads).toContain(`/usage/summary?range=week&tz=${zone}`);
  expect(server.reads).toContain(`/usage/rows?lens=agents&range=week&tz=${zone}`);
  expect(screen.getByRole('region', { name: 'This week' }).textContent).toContain('46%');
  // 3M tokens at 1M per 1%
  expect(
    within(screen.getByRole('row', { name: 'executor, open details' })).getByText('≈ 3.0%'),
  ).toBeTruthy();

  await user.click(screen.getByRole('radio', { name: 'Today' }));
  await waitFor(() => {
    expect(screen.queryByRole('row', { name: 'code-reviewer, open details' })).toBeNull();
  });
  expect(server.reads).toContain(`/usage/summary?range=today&tz=${zone}`);
  expect(server.reads).toContain(`/usage/rows?lens=agents&range=today&tz=${zone}`);

  await user.click(screen.getByRole('radio', { name: 'This week' }));
  await user.click(await screen.findByRole('row', { name: 'code-reviewer, open details' }));
  const detail = await screen.findByRole('complementary', { name: 'code-reviewer details' });
  expect(await within(detail).findByText('Save returns the full row, round 2')).toBeTruthy();
  expect(within(detail).getByText('3 findings')).toBeTruthy();
  expect(within(detail).getByText('Missing await on a db call')).toBeTruthy();

  await user.keyboard('{Escape}');
  expect(
    await screen.findByRole('complementary', { name: 'How the share of the week is worked out' }),
  ).toBeTruthy();
});

// Medium tier (the learning state). Catches: any "of week" figure shown before the estimate has its
// reports: a share in the table, the tokens tile or the header, or a percent axis on the chart.
test('while the estimate learns, no share of the week is shown anywhere', async () => {
  const server = fakeUsage({
    state: 'learning',
    tokensPer1: null,
    spread: null,
    reports: 2,
    needed: 5,
  });
  render(<Harness transport={server.transport} />);

  const row = await screen.findByRole('row', { name: 'executor, open details' });
  expect(within(row).getByText('learning')).toBeTruthy();
  const page = screen.getByRole('main');
  expect(page.textContent).not.toMatch(/≈|of a week|of limit/);
  expect(within(page).getByText('Learning')).toBeTruthy();
  expect(within(page).getByText(/2 of 5 reports needed/)).toBeTruthy();
  expect(screen.getByRole('img', { name: /tokens$/ })).toBeTruthy();
});
