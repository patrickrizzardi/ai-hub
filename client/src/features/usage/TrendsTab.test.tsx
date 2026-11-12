import type { TrendMetric, TrendSplit, UsageTrends } from '@shared/validation/UsageTabs';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { agentRow, agentsLens, Harness, json, rangeOf, usageTransport } from './usageTestKit';

afterEach(cleanup);

/*
 * The Trends tab's flow, with the network mocked at the HTTP boundary: the injected fetch answers
 * GET /usage/tabs/trends for each metric, split and account and the Agents lens's rows, and records
 * each request's query.
 */

const day = (n: number): { from: string; to: string } => ({
  from: `2026-11-${String(n).padStart(2, '0')}T00:00:00.000Z`,
  to: `2026-11-${String(n + 1).padStart(2, '0')}T00:00:00.000Z`,
});

const answer = (metric: TrendMetric, split: TrendSplit): UsageTrends => {
  const byAgent = split === 'agent';
  const unit = metric === 'time' ? 3_600 : 1;
  const [first, second]: [string, string] = byAgent ? ['1', '2'] : ['opus', 'sonnet'];
  const [firstName, secondName]: [string, string] = byAgent
    ? ['executor', 'code-reviewer']
    : ['opus', 'sonnet'];
  return {
    metric,
    split,
    range: rangeOf('week'),
    size: 'day',
    buckets: [
      {
        ...day(9),
        value: 10 * unit,
        parts: { [first]: 6 * unit, [second]: 3 * unit },
        noAgent: byAgent ? unit : 0,
        weekEarlier: 5 * unit,
      },
      {
        ...day(10),
        value: 4 * unit,
        parts: { [first]: 4 * unit },
        noAgent: 0,
        weekEarlier: null,
      },
    ],
    tiles: {
      total: { value: 14 * unit, previous: 7 * unit },
      perBucket: 7 * unit,
      busiest: { ...day(9), value: 10 * unit },
      weekOverWeek: 1,
    },
    rows: [
      { key: first, name: firstName, value: 10 * unit, previous: 5 * unit, change: 1, share: 0.71 },
      { key: second, name: secondName, value: 3 * unit, previous: null, change: null, share: 0.21 },
    ],
    noAgent: byAgent ? { value: unit, previous: 2 * unit } : null,
  };
};

const fakeTrends = (): ReturnType<typeof usageTransport> =>
  usageTransport((path, url) => {
    if (path === '/usage/tabs/trends') {
      const metric = url.searchParams.get('metric') as TrendMetric;
      const split = url.searchParams.get('split') as TrendSplit;
      const total = answer(metric, split);
      return json(
        url.searchParams.get('accountId') === '2'
          ? {
              ...total,
              rows: [],
              buckets: [],
              noAgent: null,
              tiles: {
                ...total.tiles,
                total: { value: 0, previous: 0 },
                busiest: null,
                weekOverWeek: null,
              },
            }
          : total,
      );
    }
    if (path === '/usage/rows' && url.searchParams.get('lens') === 'agents') {
      return json(
        agentsLens([agentRow(1, 'executor', { model: 'opus' }), agentRow(2, 'code-reviewer')]),
      );
    }
    return undefined;
  });

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

// Medium tier (the Trends tab's flow). Catches: the tab not opening from the address or not reading
// with the account, range and zone; the metric or split switches not reading again (and not leaving
// the default out of the address); the chart or either table not following them; and sessions with
// no agent missing from the table.
test('Trends opens from the address, and the metric and split switches read again', async () => {
  const server = fakeTrends();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=trends" />);

  expect((await screen.findByRole('tab', { name: 'Trends' })).getAttribute('aria-selected')).toBe(
    'true',
  );
  const table = await screen.findByRole('table', {
    name: 'Per agent, against the range before',
  });
  expect(server.reads).toContain(
    `/usage/tabs/trends?metric=tokens&split=agent&range=week&tz=${zone}&accountId=1`,
  );
  expect(within(screen.getByRole('region', { name: 'Tokens' })).getByText('14')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Week over week' })).getByText('+100%'),
  ).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Tokens per day, by agent' })).toBeTruthy();
  expect(within(table).getByRole('row', { name: 'executor, open details' })).toBeTruthy();
  expect(within(table).getByRole('row', { name: 'No agent, open details' })).toBeTruthy();
  const days = screen.getByRole('table', { name: 'Day by day' });
  expect(within(days).getByRole('row', { name: 'Mon 9 Nov, open details' })).toBeTruthy();

  // agent-hours reads the time metric, and the figures follow it
  await user.click(screen.getByRole('radio', { name: 'Agent-hours' }));
  await screen.findByRole('img', { name: 'Agent-hours per day, by agent' });
  expect(server.reads).toContain(
    `/usage/tabs/trends?metric=time&split=agent&range=week&tz=${zone}&accountId=1`,
  );
  expect(within(screen.getByRole('region', { name: 'Agent-hours' })).getByText('14h')).toBeTruthy();

  // per model reads the model split: its own table and no row for sessions with no agent
  await user.click(screen.getByRole('radio', { name: 'By model' }));
  const models = await screen.findByRole('table', { name: 'Per model, against the range before' });
  expect(server.reads).toContain(
    `/usage/tabs/trends?metric=time&split=model&range=week&tz=${zone}&accountId=1`,
  );
  expect(within(models).getByRole('row', { name: 'opus, open details' })).toBeTruthy();
  expect(within(models).queryByRole('row', { name: 'No agent, open details' })).toBeNull();
});

// Medium tier (the Trends tab's side panel and account switch). Catches: a day's row not opening
// what it holds; search and the Columns menu not working on the agent table; a deep link with a
// metric and split not opening them; and another account leaving the old account's figures or its
// open row on screen.
test('Trends rows open, the address sets the metric and split, and another account reads its own', async () => {
  const server = fakeTrends();
  const user = userEvent.setup();
  render(
    <Harness transport={server.transport} at="/usage?tab=trends&metric=findings&split=model" />,
  );

  const table = await screen.findByRole('table', { name: 'Per model, against the range before' });
  expect(screen.getByRole('radio', { name: 'Findings' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('img', { name: 'Findings per day, by model' })).toBeTruthy();

  await user.click(screen.getByRole('searchbox', { name: 'Search models' }));
  await user.paste('son');
  expect(within(table).queryByRole('row', { name: 'opus, open details' })).toBeNull();
  await user.clear(screen.getByRole('searchbox', { name: 'Search models' }));

  await user.click(
    within(screen.getByRole('table', { name: 'Day by day' })).getByRole('row', {
      name: 'Mon 9 Nov, open details',
    }),
  );
  const side = await screen.findByRole('complementary', { name: 'Mon 9 Nov details' });
  expect(within(side).getByText('A week earlier')).toBeTruthy();
  expect(within(side).getByText('+100%')).toBeTruthy();

  await user.click(screen.getByRole('radio', { name: 'VPM Solutions' }));
  // the other account's own answer is drawn: its empty tables and a findings total of 0 (a blank or
  // stuck page would show neither)
  expect((await screen.findAllByText('Nothing ran in this range.')).length).toBeGreaterThan(0);
  expect(within(screen.getByRole('region', { name: 'Findings' })).getByText('0')).toBeTruthy();
  expect(screen.queryByRole('row', { name: 'opus, open details' })).toBeNull();
  expect(server.reads).toContain(
    `/usage/tabs/trends?metric=findings&split=model&range=week&tz=${zone}&accountId=2`,
  );
  expect(screen.queryByRole('complementary', { name: 'Mon 9 Nov details' })).toBeNull();
});
