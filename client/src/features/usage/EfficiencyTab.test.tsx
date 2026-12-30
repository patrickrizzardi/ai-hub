import type {
  EfficiencyAlarm,
  EfficiencyFigures,
  EfficiencyRow,
  UsageEfficiency,
} from '@shared/validation/UsageTabs';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  agentRow,
  agentsLens,
  Harness,
  json,
  rangeOf,
  spread,
  usageTransport,
} from './usageTestKit';

afterEach(cleanup);

const figures = (over: Partial<EfficiencyFigures> = {}): EfficiencyFigures => ({
  runs: 14,
  tokens: 5_000_000,
  cacheHit: 0.94,
  cacheRead: 4_000_000,
  cacheWrite5m: 223_000,
  cacheWrite1h: 2_000_000,
  misses: 0,
  missTokens: 0,
  expected: { firstRequest: 12, cacheExpired: 3 },
  requests: { total: 700, perRun: spread(50) },
  tokensPerRequest: spread(38_000),
  turns: { total: 140, perRun: spread(10) },
  thinkingShare: 0.1,
  secs: 3_600,
  apiSecs: 2_000,
  apiShare: 0.56,
  offApiSecs: 1_600,
  toolSecs: 900,
  otherWaitSecs: 700,
  firstTokenMs: spread(1_500),
  context: spread(0.4),
  nudged: 1,
  webSearches: 0,
  ...over,
});

const row = (key: string, name: string, over: Partial<EfficiencyFigures> = {}): EfficiencyRow => ({
  key,
  name,
  ...figures(over),
});

const place = (title: string): EfficiencyAlarm['place'] => ({
  sessionId: 's-1',
  task: { id: 7, title },
  round: 2,
  chat: { sessionId: 's-root', title: null },
});

const claudeAgents: UsageEfficiency = {
  view: 'agent',
  range: rangeOf('week'),
  tiles: {
    cacheHit: { value: 0.88, previous: 0.89 },
    misses: { value: 1, previous: 2 },
    missTokens: 36_000,
    apiShare: { value: 0.56, previous: 0.55 },
    firstTokenMs: { value: 1_500, previous: 1_550 },
  },
  rows: [
    row('1', 'executor', { tokens: 9_000_000 }),
    row('2', 'code-reviewer', { tokens: 5_000_000, misses: 1, missTokens: 36_000, cacheHit: 0.83 }),
    row('3', 'security', { tokens: 1_000_000, cacheRead: 750_000 }),
  ],
  noAgent: figures({ runs: 3, tokens: 200_000, misses: 1, missTokens: 9_000 }),
  time: { secs: 10_800, apiSecs: 6_000, toolSecs: 2_700 },
  misses: [
    {
      reason: 'firstRequest',
      requests: 224,
      tokens: 3_010_000,
      perMiss: 13_000,
      share: 0.36,
      mostFrom: { id: 2, name: 'code-reviewer' },
    },
    { reason: 'modelChanged', requests: 0, tokens: 0, perMiss: null, share: 0, mostFrom: null },
    {
      reason: 'cacheExpired',
      requests: 15,
      tokens: 444_000,
      perMiss: 30_000,
      share: 0.053,
      mostFrom: { id: 1, name: 'executor' },
    },
    { reason: 'cliChanged', requests: 0, tokens: 0, perMiss: null, share: 0, mostFrom: null },
    { reason: 'compacted', requests: 0, tokens: 0, perMiss: null, share: 0, mostFrom: null },
    {
      reason: 'unexplained',
      requests: 1,
      tokens: 36_000,
      perMiss: 36_000,
      share: 0.004,
      mostFrom: { id: 2, name: 'code-reviewer' },
    },
  ],
  cacheWrites: 8_000_000,
  modelMix: [
    { model: 'opus', tokens: 14_000_000, share: 0.93 },
    { model: 'sonnet', tokens: 1_000_000, share: 0.07 },
  ],
  contextBands: [
    { band: 'under25', runs: 4 },
    { band: '25to50', runs: 2 },
    { band: '50to75', runs: 1 },
    { band: '75to85', runs: 0 },
    { band: '85up', runs: 1 },
  ],
  alarms: [
    {
      at: '2026-11-13T10:00:00.000Z',
      agentId: 2,
      model: 'sonnet',
      tokens: 36_000,
      place: place('Save returns the full row'),
    },
    {
      at: '2026-11-13T11:00:00.000Z',
      agentId: null,
      model: 'opus',
      tokens: 9_000,
      place: place('Plan the inbox'),
    },
  ],
  moreAlarms: 0,
};

const claudeModels: UsageEfficiency = {
  ...claudeAgents,
  view: 'model',
  noAgent: null,
  rows: [
    row('opus', 'opus', { tokens: 14_000_000 }),
    row('sonnet', 'sonnet', { tokens: 1_000_000 }),
  ],
};

const vpmAgents: UsageEfficiency = {
  ...claudeAgents,
  tiles: {
    cacheHit: { value: 0.7, previous: null },
    misses: { value: 0, previous: 0 },
    missTokens: 0,
    apiShare: { value: null, previous: null },
    firstTokenMs: { value: null, previous: null },
  },
  rows: [row('4', 'planner', { tokens: 600_000, cacheHit: 0.7 })],
  noAgent: null,
  alarms: [],
};

const fakeEfficiency = (): ReturnType<typeof usageTransport> =>
  usageTransport((path, url) => {
    const vpm = url.searchParams.get('accountId') === '2';
    if (path === '/usage/tabs/efficiency') {
      if (vpm) {
        return json(vpmAgents);
      }
      return json(url.searchParams.get('view') === 'model' ? claudeModels : claudeAgents);
    }
    if (path === '/usage/rows' && url.searchParams.get('lens') === 'agents') {
      return json(
        agentsLens(
          vpm
            ? [agentRow(4, 'planner')]
            : [
                agentRow(1, 'executor', { model: 'opus' }),
                agentRow(2, 'code-reviewer', {
                  reviewer: { findings: 3, finished: 2, perRun: 1.5, foundAny: 1, rounds: 1 },
                }),
                agentRow(3, 'security', { model: 'opus' }),
              ],
        ),
      );
    }
    return undefined;
  });

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

test('Medium: Efficiency opens from the address, narrows and shows a column (catches: the tab not opening from the address or not reading with the account, range, zone and view; and search, a chip or a column turned on in the Columns menu not changing the table)', async () => {
  const server = fakeEfficiency();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=efficiency" />);

  expect(
    (await screen.findByRole('tab', { name: 'Efficiency' })).getAttribute('aria-selected'),
  ).toBe('true');
  const table = await screen.findByRole('table', { name: 'Per agent' });
  expect(server.reads).toContain(
    `/usage/tabs/efficiency?view=agent&range=week&tz=${zone}&accountId=1`,
  );
  expect(
    within(screen.getByRole('region', { name: 'Cache hit rate' })).getByText('88%'),
  ).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Cache hit rate' })).getByText('−1 pts'),
  ).toBeTruthy();
  expect(within(table).getByRole('row', { name: 'executor, open details' })).toBeTruthy();
  expect(within(table).getByRole('row', { name: 'No agent, open details' })).toBeTruthy();

  await user.click(screen.getByRole('searchbox', { name: 'Search agents' }));
  await user.paste('security');
  expect(within(table).queryByRole('row', { name: 'executor, open details' })).toBeNull();
  expect(within(table).getByRole('row', { name: 'security, open details' })).toBeTruthy();
  await user.clear(screen.getByRole('searchbox', { name: 'Search agents' }));
  await user.click(screen.getByRole('button', { name: /With unexpected misses/ }));
  expect(within(table).queryByRole('row', { name: 'security, open details' })).toBeNull();
  expect(within(table).getByRole('row', { name: 'code-reviewer, open details' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /With unexpected misses/ }));

  expect(within(table).queryByRole('columnheader', { name: /Reads/ })).toBeNull();
  await user.click(
    within(screen.getByRole('region', { name: 'Per agent' })).getByRole('button', {
      name: /Columns/,
    }),
  );
  await user.click(await screen.findByRole('checkbox', { name: 'Cache reads' }));
  expect(await within(table).findByRole('columnheader', { name: /Reads/ })).toBeTruthy();
  expect(
    within(within(table).getByRole('row', { name: 'executor, open details' })).getByText('4.00M'),
  ).toBeTruthy();
  await user.keyboard('{Escape}');
});

test("Medium: Efficiency rows open their misses, and the view and account switches read again (catches: a row not opening everything it holds with its unexpected misses; the per-agent / per-model switch not reading the other view; and another account leaving the old account's figures or its open row on screen)", async () => {
  const server = fakeEfficiency();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=efficiency" />);
  const table = await screen.findByRole('table', { name: 'Per agent' });

  await user.click(within(table).getByRole('row', { name: 'code-reviewer, open details' }));
  const side = await screen.findByRole('complementary', { name: 'code-reviewer details' });
  expect(within(side).getByText('Save returns the full row, round 2')).toBeTruthy();
  expect(within(side).getByText('Cache reads')).toBeTruthy();
  expect(within(side).getByText('Web searches')).toBeTruthy();

  await user.click(within(table).getByRole('row', { name: 'No agent, open details' }));
  const none = await screen.findByRole('complementary', { name: 'No agent details' });
  expect(within(none).getByText('Plan the inbox, round 2')).toBeTruthy();
  expect(within(none).queryByText('Save returns the full row, round 2')).toBeNull();
  await user.click(within(table).getByRole('row', { name: 'code-reviewer, open details' }));

  await user.click(screen.getByRole('radio', { name: 'Per model' }));
  expect(await screen.findByRole('table', { name: 'Per model' })).toBeTruthy();
  expect(server.reads).toContain(
    `/usage/tabs/efficiency?view=model&range=week&tz=${zone}&accountId=1`,
  );
  expect(screen.queryByRole('complementary', { name: 'code-reviewer details' })).toBeNull();
  expect(screen.getByRole('row', { name: 'opus, open details' })).toBeTruthy();

  await user.click(screen.getByRole('radio', { name: 'VPM Solutions' }));
  await waitFor(() => {
    expect(
      within(screen.getByRole('region', { name: 'Cache hit rate' })).getByText('70%'),
    ).toBeTruthy();
  });
  expect(server.reads).toContain(
    `/usage/tabs/efficiency?view=model&range=week&tz=${zone}&accountId=2`,
  );
});

test('Medium: the tab strip moves by keyboard (catches: the strip not keeping its place in the address, and the keys that move a tablist (arrows, Home, End) not moving the selection and focus together)', async () => {
  const server = fakeEfficiency();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage" />);

  const strip = await screen.findByRole('tablist', { name: 'Usage views' });
  const tabs = within(strip).getAllByRole('tab');
  expect(tabs.map((tab) => tab.textContent)).toEqual([
    'Spend',
    'Quality',
    'Efficiency',
    'Tools',
    'Reliability',
    'Rules and picker',
    'Waiting',
    'Trends',
    'Machine',
  ]);
  expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');

  tabs[0]?.focus();
  await user.keyboard('{ArrowRight}');
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Quality' }).getAttribute('aria-selected')).toBe('true');
  });
  expect(document.activeElement === screen.getByRole('tab', { name: 'Quality' })).toBe(true);
  expect(screen.getByRole('tabpanel', { name: 'Quality' })).toBeTruthy();

  await user.keyboard('{ArrowRight}{ArrowRight}');
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Tools' }).getAttribute('aria-selected')).toBe('true');
  });
  expect(screen.getByRole('tabpanel', { name: 'Tools' })).toBeTruthy();

  await user.keyboard('{End}');
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Machine' }).getAttribute('aria-selected')).toBe('true');
  });
  expect(document.activeElement === screen.getByRole('tab', { name: 'Machine' })).toBe(true);

  await user.keyboard('{Home}');
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Spend' }).getAttribute('aria-selected')).toBe('true');
  });
  expect(document.activeElement === screen.getByRole('tab', { name: 'Spend' })).toBe(true);
  expect(await screen.findByRole('tabpanel', { name: 'Spend' })).toBeTruthy();
});
