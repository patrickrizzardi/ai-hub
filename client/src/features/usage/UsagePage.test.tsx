import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type {
  AgentUsageDetail,
  AgentUsageRow,
  TaskUsageDetail,
  TaskUsageRow,
  UsageAccounts,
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
 * GET /usage/accounts, /usage/summary, /usage/rows and /usage/agents/:id as
 * server/transport/http/usageStats.ts does, on a small world of two accounts whose figures differ
 * by account and range, and records each request's query. The page is rendered in the app shell,
 * which reads the plan meters and the Inbox's counts.
 */

// Claude is the default; VPM Solutions ran a little this week and nothing today.
const accounts: UsageAccounts = {
  accounts: [
    { id: 1, name: 'Claude', isDefault: true, weekResetsAt: '2026-11-16T00:00:00.000Z' },
    { id: 2, name: 'VPM Solutions', isDefault: false, weekResetsAt: '2026-11-18T18:00:00.000Z' },
  ],
};

const vpmPer: TokensPerPercent = {
  state: 'learning',
  tokensPer1: null,
  spread: null,
  reports: 2,
  needed: 5,
};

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
  // not the live plan limits' 41% and 46%, so a header that reads these shows the wrong figure
  fiveHour: { percent: 33, resetsAt: null, measuredAt: '2026-11-13T14:50:00.000Z', pace: 64 },
  sevenDay: {
    percent: 52,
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

const taskRow: TaskUsageRow = {
  key: '7',
  name: 'Save returns the full row',
  runs: 3,
  tokens: 1_200_000,
  secs: 900,
  costMicros: 700_000,
  plan: 'Board polish',
  rounds: 2,
  findings: 2,
  worker: 'executor',
  status: 'inReview',
  blockedBy: null,
};

const taskDetail: TaskUsageDetail = {
  key: '7',
  workers: [
    {
      sessionId: 'w-1',
      agentName: 'executor',
      model: 'opus',
      effort: 'high',
      tokens: 900_000,
      secs: 600,
      live: false,
    },
  ],
  rounds: [
    {
      round: 1,
      runs: [
        {
          sessionId: 'v-1',
          agentName: 'code-reviewer',
          model: 'sonnet',
          effort: 'high',
          tokens: 200_000,
          secs: 200,
          live: false,
          verdict: 'fail',
          findings: ['Missing await on a db call', 'Error swallowed in a catch'],
        },
      ],
    },
    {
      round: 2,
      runs: [
        {
          sessionId: 'v-2',
          agentName: 'code-reviewer',
          model: 'sonnet',
          effort: 'high',
          tokens: 100_000,
          secs: 100,
          live: false,
          verdict: 'pass',
          findings: [],
        },
      ],
    },
  ],
};

/** What one read is for: VPM Solutions (account 2) ran a little this week and nothing today. */
interface ReadOf {
  readonly range: UsageRangeName;
  readonly vpm: boolean;
  readonly idle: boolean;
}

const readOf = (url: URL): ReadOf => {
  const range = (url.searchParams.get('range') ?? 'week') as UsageRangeName;
  const vpm = url.searchParams.get('accountId') === '2';
  return { range, vpm, idle: vpm && range === 'today' };
};

const summaryAnswer = ({ range, vpm, idle }: ReadOf, per: TokensPerPercent): UsageSummary => {
  if (!vpm) {
    return summaryOf(range, per);
  }
  const summary = summaryOf(range, vpmPer);
  return {
    ...summary,
    tiles: {
      ...summary.tiles,
      tokens: { value: idle ? 0 : 600_000, previous: 0 },
      runs: { value: idle ? 0 : 3, previous: 0 },
    },
  };
};

const agentRowsOf = ({ range, vpm, idle }: ReadOf): Array<AgentUsageRow> => {
  if (vpm) {
    return idle ? [] : [agentRow(4, 'planner', { runs: 3, tokens: 600_000, share: 1 })];
  }
  return range === 'today' ? todayRows : weekRows;
};

const taskRowsOf = ({ vpm, idle }: ReadOf): Array<TaskUsageRow> => {
  if (!vpm) {
    return [taskRow];
  }
  return idle ? [] : [{ ...taskRow, tokens: 200_000 }];
};

const rowsAnswer = (lens: string | null, read: ReadOf): UsageRows => {
  const { vpm, idle } = read;
  const range = rangeOf(read.range);
  const total = vpm
    ? { runs: idle ? 0 : 3, tokens: idle ? 0 : 600_000, secs: 0, costMicros: 0 }
    : { runs: 12, tokens: 5_000_000, secs: 3_600, costMicros: 3_000_000 };
  const outside = vpm
    ? { ...total, runs: 0, tokens: idle ? 0 : 400_000 }
    : { runs: 9, tokens: 3_800_000, secs: 2_700, costMicros: 2_300_000 };
  if (lens === 'agents') {
    return {
      lens: 'agents',
      range,
      buckets: { size: 'day', start: '2026-11-09T00:00:00.000Z', count: 3 },
      total,
      noAgent: { runs: 0, tokens: 0, secs: 0, costMicros: 0 },
      rows: agentRowsOf(read),
    };
  }
  if (lens === 'tasks') {
    return { lens: 'tasks', range, total, outside, rows: taskRowsOf(read) };
  }
  return { lens: 'chats', range, total, outside: total, rows: [] };
};

// Each account's live figures; VPM Solutions reported last, so the newest report is its own.
const vpmLimits = {
  fiveHour: { percent: 0, resetsAt: null },
  sevenDay: { percent: 11, resetsAt: '2026-11-18T18:00:00.000Z' },
  measuredAt: '2026-11-13T14:55:00.000Z',
};

const planLimitsAnswer = {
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

const fakeUsage = (
  per: TokensPerPercent,
): { readonly transport: Transport; readonly reads: Array<string> } => {
  const library = fakeServer();
  const reads: Array<string> = [];
  // the first read of a task's detail fails, so the open row's retry has something to answer
  let taskReads = 0;
  const answer = (input: string): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    if (path.startsWith('/usage/')) {
      reads.push(`${path}${url.search}`);
    }
    if (path === '/usage/accounts') {
      return json(accounts);
    }
    if (path === '/usage/summary') {
      return json(summaryAnswer(readOf(url), per));
    }
    if (path === '/usage/rows') {
      return json(rowsAnswer(url.searchParams.get('lens'), readOf(url)));
    }
    if (path === '/usage/tasks/7') {
      taskReads += 1;
      return taskReads === 1
        ? json({ error: 'The usage database is busy' }, 500)
        : json(taskDetail);
    }
    if (path === '/usage/agents/2') {
      return json(reviewerDetail);
    }
    if (path === '/plan-limits') {
      return json(planLimitsAnswer);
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

const Harness = ({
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

const calibrated: TokensPerPercent = {
  state: 'calibrated',
  tokensPer1: 1_000_000,
  spread: 200_000,
  reports: 6,
  needed: 5,
};

// Medium tier (the Agents lens's flow). Catches: the page not reading the summary and rows with
// the browser's time zone and the default account, a range change not reading again, a row not
// opening the agent's detail (its runs and findings), Escape not returning to the estimate's panel,
// the header showing a percentage other than the account's own live one (the summary's, or the
// newest report's, which is the other account's), focus left on the row behind the opened panel,
// and a table with no name.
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
  expect(server.reads).toContain(`/usage/summary?range=week&tz=${zone}&accountId=1`);
  expect(server.reads).toContain(`/usage/rows?lens=agents&range=week&tz=${zone}&accountId=1`);
  const week = screen.getByRole('region', { name: 'This week' }).textContent;
  expect(week).toContain('46%');
  expect(week).not.toContain('52%');
  const fiveHour = screen.getByRole('region', { name: '5-hour window' }).textContent;
  expect(fiveHour).toContain('41%');
  expect(fiveHour).not.toContain('33%');
  expect(screen.getByRole('table', { name: 'Agents' })).toBeTruthy();
  // 3M tokens at 1M per 1%
  expect(
    within(screen.getByRole('row', { name: 'executor, open details' })).getByText('≈ 3.0%'),
  ).toBeTruthy();

  await user.click(screen.getByRole('radio', { name: 'Today' }));
  await waitFor(() => {
    expect(screen.queryByRole('row', { name: 'code-reviewer, open details' })).toBeNull();
  });
  expect(server.reads).toContain(`/usage/summary?range=today&tz=${zone}&accountId=1`);
  expect(server.reads).toContain(`/usage/rows?lens=agents&range=today&tz=${zone}&accountId=1`);

  await user.click(screen.getByRole('radio', { name: 'This week' }));
  await user.click(await screen.findByRole('row', { name: 'code-reviewer, open details' }));
  const detail = await screen.findByRole('complementary', { name: 'code-reviewer details' });
  // opening an agent moves focus into its panel
  expect(document.activeElement).toBe(
    within(detail).getByRole('heading', { name: 'code-reviewer' }),
  );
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

// Medium tier (the Tasks and Chats lenses' flow). Catches: a task row that does not expand into its
// worker and its verifier rounds, an expansion error with no way to retry (or one no screen reader is told of), an "outside" row missing
// (so the column no longer adds up to the Tokens tile), and the outside row staying when a search
// narrows the list.
test('Tasks expands a row into its worker and rounds, and each lens ends with its outside row', async () => {
  const server = fakeUsage(calibrated);
  const user = userEvent.setup();
  render(<Harness transport={server.transport} />);

  await user.click(await screen.findByRole('radio', { name: /^Tasks/ }));
  const row = await screen.findByRole('row', { name: 'Save returns the full row' });
  expect(row.getAttribute('aria-expanded')).toBe('false');
  // 1.2M of 5M tokens, and the rest outside any task: the column adds up to the tile
  expect(screen.getByText('Outside any task')).toBeTruthy();
  expect(screen.getByText('3.80M')).toBeTruthy();

  await user.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  // the failure is announced, with its retry inside the announcement
  const failure = await screen.findByRole('alert');
  expect(failure.textContent).toContain('The usage database is busy');
  await user.click(within(failure).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Worker')).toBeTruthy();
  expect(screen.getByText('one session across 2 rounds')).toBeTruthy();
  expect(screen.getByText('Round 1')).toBeTruthy();
  expect(screen.getByText('Round 2')).toBeTruthy();
  expect(screen.getByText('2 findings')).toBeTruthy();
  expect(screen.getByText('Passed')).toBeTruthy();
  expect(server.reads.filter((read) => read.startsWith('/usage/tasks/7'))).toHaveLength(2);

  await user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'nothing');
  expect(screen.queryByText('Outside any task')).toBeNull();
  // the empty list is announced
  expect(screen.getAllByRole('status').map((region) => region.textContent)).toContain(
    'Nothing matches. Clear the search or pick another filter.',
  );
  await user.clear(screen.getByRole('searchbox', { name: 'Search tasks' }));

  await user.click(screen.getByRole('radio', { name: /^Chats/ }));
  expect(await screen.findByText('Outside any chat')).toBeTruthy();
});

// Medium tier (the phone layout's flow). Catches: an agent opened on a phone leaving focus on a list
// that is hidden behind its detail, and a Sort button that does not say which way it sorts.
test('on a phone, the Sort row says its direction and opening an agent focuses the way back', async () => {
  const original = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({
    matches: query.includes('700px'),
    media: query,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  })) as unknown as typeof globalThis.matchMedia;
  try {
    const server = fakeUsage(calibrated);
    const user = userEvent.setup();
    render(<Harness transport={server.transport} />);

    const sort = await screen.findByRole('group', { name: 'Sort by' });
    await user.click(within(sort).getByRole('button', { name: 'Runs' }));
    expect(within(sort).getByRole('button', { name: 'Runs, descending' })).toBeTruthy();
    await user.click(within(sort).getByRole('button', { name: 'Runs, descending' }));
    expect(within(sort).getByRole('button', { name: 'Runs, ascending' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'code-reviewer, open details' }));
    const detail = await screen.findByRole('complementary', { name: 'code-reviewer details' });
    expect(document.activeElement).toBe(within(detail).getByRole('button', { name: 'Agents' }));
  } finally {
    globalThis.matchMedia = original;
  }
});

// Medium tier (the account switch's flow). Catches: the page opening on an account other than the
// default, a switch that does not read the other account's figures (or reads them under the first
// account's cache), an agent left open or a row left expanded from the other account, the header
// keeping the first account's percentages or estimate, the empty state missing when the account ran
// nothing, and an account in the address not opening on a reload.
test('the account switch shows one account at a time, with its learning and empty states', async () => {
  const server = fakeUsage(calibrated);
  const user = userEvent.setup();
  const { unmount } = render(<Harness transport={server.transport} />);

  expect(await screen.findByRole('row', { name: 'code-reviewer, open details' })).toBeTruthy();
  const switcher = screen.getByRole('radiogroup', { name: 'Account' });
  expect(
    within(switcher)
      .getByRole('radio', { name: /^Claude/ })
      .getAttribute('aria-checked'),
  ).toBe('true');
  expect(screen.getByText('Week resets Monday 00:00')).toBeTruthy();
  await user.click(screen.getByRole('row', { name: 'code-reviewer, open details' }));
  await screen.findByRole('complementary', { name: 'code-reviewer details' });

  await user.click(within(switcher).getByRole('radio', { name: /^VPM Solutions/ }));
  expect(await screen.findByRole('row', { name: 'planner, open details' })).toBeTruthy();
  expect(screen.queryByRole('row', { name: 'code-reviewer, open details' })).toBeNull();
  expect(
    screen.getByRole('complementary', { name: 'How the share of the week is worked out' }),
  ).toBeTruthy();
  expect(
    server.reads.some((read) => read.startsWith('/usage/summary?') && read.endsWith('accountId=2')),
  ).toBe(true);
  const week = screen.getByRole('region', { name: 'This week' }).textContent;
  expect(week).toContain('11%');
  expect(week).not.toContain('46%');
  expect(screen.getByRole('region', { name: '5-hour window' }).textContent).toContain(
    'No window open. The next run on this account starts one.',
  );
  const header = screen.getByRole('region', { name: 'Tokens per 1% of the week' });
  expect(within(header).getByText('Learning')).toBeTruthy();
  expect(within(header).getByText(/2 of 5 reports needed/)).toBeTruthy();
  expect(screen.getByText(/This is the estimate for VPM Solutions\./)).toBeTruthy();

  // a row expanded on this account is closed by going back to the other
  await user.click(screen.getByRole('radio', { name: /^Tasks/ }));
  await user.click(await screen.findByRole('row', { name: 'Save returns the full row' }));
  await user.click(within(switcher).getByRole('radio', { name: /^Claude/ }));
  await waitFor(() => {
    expect(
      screen.getByRole('row', { name: 'Save returns the full row' }).getAttribute('aria-expanded'),
    ).toBe('false');
  });

  await user.click(within(switcher).getByRole('radio', { name: /^VPM Solutions/ }));
  await user.click(screen.getByRole('radio', { name: 'Today' }));
  expect(await screen.findByText('VPM Solutions ran nothing today.')).toBeTruthy();
  expect(screen.queryByRole('table', { name: 'Tasks' })).toBeNull();
  unmount();

  // the account in the address opens again on a reload
  const reloaded = fakeUsage(calibrated);
  render(<Harness transport={reloaded.transport} at="/usage?account=2" />);
  expect(await screen.findByRole('row', { name: 'planner, open details' })).toBeTruthy();
  expect(reloaded.reads.filter((read) => read.includes('accountId=1'))).toEqual([]);
});
