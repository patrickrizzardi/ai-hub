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
import { QueryClient } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Transport } from '../library/api/http';
import {
  accounts,
  describedBy,
  Harness,
  json,
  onPhone,
  planLimitsAnswer,
  usageTransport,
} from './usageTestKit';

afterEach(cleanup);

/*
 * The Usage page's flow, with the network mocked at the HTTP boundary: the injected fetch answers
 * GET /usage/accounts, /usage/summary, /usage/rows and /usage/agents/:id as
 * server/transport/http/usageStats.ts does, on a small world of two accounts whose figures differ
 * by account and range, and records each request's query. The page is rendered in the app shell,
 * which reads the plan meters and the Inbox's counts.
 */

// an account with a Claude account and no weekly report for the current week
const vpmWeek: UsageSummary['week'] = { report: null };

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
    spread: {
      tokens: { avg: 250_000, median: 210_000, p95: 640_000 },
      secs: { avg: 300, median: 240, p95: 900 },
    },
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

const summaryOf = (range: UsageRangeName, week: UsageSummary['week']): UsageSummary => ({
  range: rangeOf(range),
  // not the live plan limits' 41% and 46%, so a header that reads these shows the wrong figure
  fiveHour: { percent: 33, resetsAt: null, measuredAt: '2026-11-13T14:50:00.000Z', pace: 64 },
  sevenDay: {
    percent: 52,
    resetsAt: '2026-11-16T00:00:00.000Z',
    measuredAt: '2026-11-13T14:50:00.000Z',
    pace: 70,
  },
  week,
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

const summaryAnswer = ({ range, vpm, idle }: ReadOf, week: UsageSummary['week']): UsageSummary => {
  if (!vpm) {
    return summaryOf(range, week);
  }
  const summary = summaryOf(range, vpmWeek);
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

const fakeUsage = (
  week: UsageSummary['week'],
  accountsNow?: UsageAccounts,
): { readonly transport: Transport; readonly reads: Array<string> } => {
  // the first read of a task's detail fails, so the open row's retry has something to answer
  let taskReads = 0;
  return usageTransport((path, url) => {
    if (path === '/usage/accounts' && accountsNow !== undefined) {
      return json(accountsNow);
    }
    if (path === '/usage/summary') {
      return json(summaryAnswer(readOf(url), week));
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
    return undefined;
  });
};

// This week's report: 10% over 10M tokens, which is 1M tokens per 1%
const calibrated: UsageSummary['week'] = {
  report: {
    percent: 10,
    tokens: 10_000_000,
    resetsAt: '2026-11-16T00:00:00.000Z',
    measuredAt: '2026-11-13T14:50:00.000Z',
  },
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

// Medium tier (the no-report state). Catches: any "of week" figure shown with no weekly report for
// the week: a share in the table, the tokens tile or the header, or a percent axis on the chart.
test('with no weekly report, no share of the week is shown anywhere', async () => {
  const server = fakeUsage({ report: null });
  render(<Harness transport={server.transport} />);

  const row = await screen.findByRole('row', { name: 'executor, open details' });
  expect(within(row).getByText('—')).toBeTruthy();
  const page = screen.getByRole('main');
  expect(page.textContent).not.toMatch(/≈|of a week|of limit/);
  expect(within(page).getByText('No report yet')).toBeTruthy();
  expect(screen.getByRole('img', { name: /tokens$/ })).toBeTruthy();
});

// Medium tier (the Tasks and Chats lenses' flow). Catches: a task row that does not expand into its
// worker and its verifier rounds, a verifier's findings reachable only by hovering its chip, an expansion error with no way to retry (or one no screen reader is told of), an "outside" row missing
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
  // what the verifier said is page text (a tooltip on the chip would need a hover): a keyboard and a screen reader reach it
  const said = screen.getByRole('list', { name: 'Findings of code-reviewer' });
  expect(
    within(said)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['Missing await on a db call', 'Error swallowed in a catch']);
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
// that is hidden behind its detail, a Sort button that does not say which way it sorts, an agent's
// card whose figures a screen reader never hears, and a verifier's findings on an expanded card
// that only a tooltip would show.
test('on a phone, the Sort row says its direction, a card reads its figures, and opening an agent focuses the way back', async () => {
  await onPhone(async () => {
    const server = fakeUsage(calibrated);
    const user = userEvent.setup();
    render(<Harness transport={server.transport} />);

    const sort = await screen.findByRole('group', { name: 'Sort by' });
    await user.click(within(sort).getByRole('button', { name: 'Runs' }));
    expect(within(sort).getByRole('button', { name: 'Runs, descending' })).toBeTruthy();
    await user.click(within(sort).getByRole('button', { name: 'Runs, descending' }));
    expect(within(sort).getByRole('button', { name: 'Runs, ascending' })).toBeTruthy();

    const card = screen.getByRole('button', { name: 'code-reviewer, open details' });
    expect(describedBy(card)).toContain('Tokens 1.50M, ');
    expect(describedBy(card)).toContain('Time 20m, ');
    await user.click(card);
    const detail = await screen.findByRole('complementary', { name: 'code-reviewer details' });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(detail).getByRole('button', { name: 'Back to Agents' }),
      );
    });

    await user.click(within(detail).getByRole('button', { name: 'Back to Agents' }));
    await user.click(screen.getByRole('radio', { name: /^Tasks/ }));
    await user.click(await screen.findByRole('button', { name: /^Save returns the full row/ }));
    await user.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' }),
    );
    const said = await screen.findByRole('list', { name: 'Findings of code-reviewer' });
    expect(within(said).getByText('Missing await on a db call')).toBeTruthy();
  });
});

// Medium tier (the Spend tables' Columns control). Catches: the per-run median and 95th percentile
// columns showing before the menu turns them on, reading another figure of the row's spread, or
// the menu's choice not reaching the table; a row sent without a spread drawing a number.
test('the Agents table offers per-run percentiles from the Columns menu, off at first', async () => {
  const server = fakeUsage(calibrated);
  const user = userEvent.setup();
  render(<Harness transport={server.transport} />);

  const table = await screen.findByRole('table', { name: 'Agents' });
  expect(within(table).queryByRole('columnheader', { name: /Tokens\/run/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: /Columns/ }));
  await user.click(await screen.findByRole('checkbox', { name: 'Tokens, median' }));
  await user.click(screen.getByRole('checkbox', { name: 'Time, 95th percentile' }));

  expect(await within(table).findByRole('columnheader', { name: /Tokens\/run med/ })).toBeTruthy();
  // the cells of the two new columns, found by their headers
  const headers = Array.from(
    Array.from(table.querySelectorAll('thead tr')).at(-1)?.querySelectorAll('th') ?? [],
    (cell) => cell.textContent,
  );
  const median = headers.findIndex((text) => text.includes('Tokens/run med'));
  const p95 = headers.findIndex((text) => text.includes('Time/run p95'));
  expect(median).toBeGreaterThan(0);
  expect(p95).toBeGreaterThan(median);
  const cellsOf = (row: HTMLElement): Array<string> =>
    Array.from(row.querySelectorAll('td'), (cell) => cell.textContent);
  // 210k tokens at the median and 900 s at the 95th percentile
  const reviewer = cellsOf(within(table).getByRole('row', { name: 'code-reviewer, open details' }));
  expect([reviewer[median], reviewer[p95]]).toEqual(['210k', '15m']);
  // an agent whose row came without a spread draws no number in them (not 0, not NaN)
  const executor = cellsOf(within(table).getByRole('row', { name: 'executor, open details' }));
  expect([executor[median], executor[p95]]).toEqual(['·', '·']);
});

// Medium tier (the header after the weekly reset). Catches: "This week" still showing last week's
// percent after its window reset (the report says 87% and a reset that has passed) beside a chart that
// has rolled to the new week, with a "resets ... in now" line; and, for an account idle more than a
// week, a header naming the raw report's old reset (28 Oct) as the day the new week began when the
// current window began on the server's rolled start (11 Nov).
test.each([
  {
    idle: 'a day',
    resets: '2026-11-12T09:00:00.000Z',
    start: '2026-11-12T09:00:00.000Z',
    began: '12 Nov',
  },
  {
    idle: 'over a week',
    resets: '2026-10-28T09:00:00.000Z',
    start: '2026-11-11T09:00:00.000Z',
    began: '11 Nov',
  },
])(
  'after the weekly reset ($idle idle) the header shows the new week at 0% and its real start',
  async ({ resets, start, began }) => {
    const server = usageTransport((path, url) => {
      if (path === '/plan-limits') {
        const answer = {
          ...planLimitsAnswer,
          accounts: planLimitsAnswer.accounts.map((one) =>
            one.id === 1
              ? {
                  ...one,
                  limits: {
                    ...one.limits,
                    sevenDay: { percent: 87, resetsAt: resets },
                  },
                }
              : one,
          ),
        };
        return json(answer);
      }
      if (path === '/usage/summary') {
        const summary = summaryAnswer(readOf(url), calibrated);
        return json({ ...summary, weekly: { ...summary.weekly, start } });
      }
      return undefined;
    });
    render(<Harness transport={server.transport} />);

    const week = await screen.findByRole('region', { name: 'This week' });
    expect(week.textContent).toContain('0%');
    expect(week.textContent).toContain(`A new week began`);
    expect(week.textContent).toContain(`, ${began}.`);
    expect(week.textContent).not.toContain('28 Oct');
    expect(week.textContent).not.toContain('87%');
    expect(week.textContent).not.toContain('in now');
  },
);

// Medium tier (the account switch's flow). Catches: the page opening on an account other than the
// default, a switch that does not read the other account's figures (or reads them under the first
// account's cache), an agent left open or a row left expanded from the other account, the header
// keeping the first account's percentages or estimate, the empty state missing when the account ran
// nothing, and an account in the address not opening on a reload.
test('the account switch shows one account at a time, with its no-report and empty states', async () => {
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
  expect(within(header).getByText('No report yet')).toBeTruthy();
  expect(screen.getByText(/This is the split for VPM Solutions\./)).toBeTruthy();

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

test('High: a 404 from reading the figures of an account deleted since the last visit', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['usage', 'accounts'], accounts);
  const afterDelete: UsageAccounts = {
    accounts: accounts.accounts
      .filter((account) => account.id === 2)
      .map((account) => ({ ...account, isDefault: true })),
  };
  const server = fakeUsage(calibrated, afterDelete);
  render(<Harness transport={server.transport} client={client} />);

  expect(await screen.findByRole('row', { name: 'planner, open details' })).toBeTruthy();
  expect(server.reads.filter((read) => read.includes('accountId=1'))).toEqual([]);
});
