import type { PickerAgent, RuleEffect, UsagePicker } from '@shared/validation/UsagePicker';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { Harness, json, rangeOf, spread, usageTransport } from './usageTestKit';

afterEach(cleanup);

/*
 * The Rules and picker tab's flow, with the network mocked at the HTTP boundary: the injected fetch
 * answers GET /usage/tabs/rules (which names no account) and the Library's agents, and records each
 * request's query.
 */

const tokens = { input: 40, cacheWrite: 0, cacheRead: 1_100, output: 20, total: 1_160 };

const agent = (over: Partial<PickerAgent>): PickerAgent => ({
  id: 1,
  name: 'executor',
  calls: 600,
  answered: 300,
  timedOut: 280,
  errored: 20,
  timeoutRate: 280 / 600,
  latencyMs: { avg: 2_100, median: 1_800, p95: 4_000 },
  tokens: spread(1_160),
  picksPerCall: 1.4,
  pickedNone: 0.2,
  rulesOffered: 3,
  offeredPerCall: 3,
  estimatedUsd: 0.004,
  relevanceRules: [
    { ruleId: 1, name: 'Use the Result type', picked: 90 },
    { ruleId: 4, name: 'Old unused rule', picked: 0 },
  ],
  ...over,
});

const rule = (over: Partial<RuleEffect>): RuleEffect => ({
  id: 1,
  name: 'Use the Result type',
  trigger: 'RELEVANCE',
  globs: [],
  projectId: null,
  tokens: 300,
  carriedBy: [{ id: 1, name: 'executor' }],
  agents: 1,
  picked: 90,
  injected: 60,
  alreadySent: 30,
  sessions: 60,
  tokensAdded: 18_000,
  injectedInto: [{ agentId: 1, name: 'executor', sessions: 60 }],
  ...over,
});

const claude: UsagePicker = {
  purpose: 'relevance',
  range: { ...rangeOf('week'), from: '2026-11-09T00:00:00.000Z' },
  tiles: {
    calls: {
      value: 758,
      previous: 600,
      answeredShare: { value: 0.54, previous: 0.7 },
    },
    timedOut: {
      value: 0.46,
      previous: 0.3,
      caps: [
        { timeoutMs: 2_500, calls: 400, timedOut: 250, timeoutRate: 0.625 },
        { timeoutMs: 4_000, calls: 358, timedOut: 100, timeoutRate: 0.279 },
      ],
    },
    latencyMs: {
      average: { value: 2_100, previous: 1_800 },
      p95: { value: 4_000, previous: 3_500 },
    },
    picksPerCall: { value: 1.4, previous: 1.2 },
    pickedNone: { value: 0.2, previous: 0.3 },
  },
  panel: {
    calls: 758,
    answered: 408,
    timedOut: 350,
    errored: 0,
    caps: [
      { timeoutMs: 2_500, calls: 400, timedOut: 250, timeoutRate: 0.625 },
      { timeoutMs: 4_000, calls: 358, timedOut: 100, timeoutRate: 0.279 },
    ],
    latencyMs: { average: 2_100, p95: 4_000 },
    tokens: { input: 16_000, cacheWrite: 0, cacheRead: 440_000, output: 8_000, total: 464_000 },
    tokensPerAnswered: tokens,
    offered: { picked: 570, offered: 1_224, rate: 0.466 },
    estimatedUsd: 0.31,
  },
  size: 'day',
  buckets: [
    {
      from: '2026-11-09T00:00:00.000Z',
      to: '2026-11-10T00:00:00.000Z',
      answered: 100,
      timedOut: 250,
      errored: 0,
    },
    {
      from: '2026-11-10T00:00:00.000Z',
      to: '2026-11-11T00:00:00.000Z',
      answered: 150,
      timedOut: 60,
      errored: 0,
    },
    {
      from: '2026-11-11T00:00:00.000Z',
      to: '2026-11-12T00:00:00.000Z',
      answered: 158,
      timedOut: 40,
      errored: 0,
    },
  ],
  capChanges: [{ at: '2026-11-10T09:00:00.000Z', fromMs: 2_500, toMs: 4_000, bucket: 1 }],
  agents: [agent({}), agent({ id: null, name: null, calls: 158, relevanceRules: [] })],
  rules: [
    rule({}),
    rule({
      id: 2,
      name: 'Never use any',
      trigger: 'ALWAYS',
      tokens: 120,
      picked: null,
      injected: null,
      alreadySent: null,
      sessions: 50,
      tokensAdded: 6_000,
      injectedInto: [],
    }),
    rule({
      id: 3,
      name: 'Migrations are append only',
      trigger: 'GLOB',
      globs: ['server/migrations/**'],
      picked: null,
      alreadySent: null,
      injected: 10,
      tokensAdded: 3_000,
      injectedInto: [{ agentId: null, name: null, sessions: 10 }],
    }),
    rule({
      id: 4,
      name: 'Old unused rule',
      picked: 0,
      injected: 0,
      alreadySent: 0,
      sessions: 0,
      tokensAdded: 0,
      injectedInto: [],
    }),
  ],
  neverPicked: [4],
  alwaysByTokens: [2],
};

const fakeRules = (): ReturnType<typeof usageTransport> =>
  usageTransport((path) => {
    if (path === '/usage/tabs/rules') {
      return json(claude);
    }
    if (path === '/agents') {
      return json([
        {
          id: 1,
          name: 'executor',
          defaultModel: 'opus',
          defaultEffort: 'high',
          verifierLens: null,
        },
      ]);
    }
    return undefined;
  });

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

// Medium tier (the Rules and picker tab's flow). Catches: the tab asking for one account's figures
// (the picker's calls belong to the user, so the request must name none, however the address names
// the account); the account switch still choosing an account on a tab it does not change; the
// dollars shown as if they were a bill; and the cap change missing from the chart, so a drop in
// timeouts shows with nothing to explain it.
test('Rules and picker reads no account, marks the cap change and says the dollars are an estimate', async () => {
  const server = fakeRules();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=rules&account=2" />);

  expect((await screen.findByText('Covers both accounts.')).textContent).toBeTruthy();
  const timedOut = within(await screen.findByRole('region', { name: 'Timed out' }));
  expect(await timedOut.findByText('2.5 s cap: 63%, 4.0 s cap: 28%')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Picker calls' })).getByText('54% answered'),
  ).toBeTruthy();
  expect(server.reads).toContain(`/usage/tabs/rules?range=week&tz=${zone}`);
  expect(
    server.reads.filter((read) => read.includes('accountId') && read.includes('rules')),
  ).toEqual([]);

  // the account line still names the account in the address, but the switch chooses none
  const claudeButton = screen.getByRole('radio', { name: /Claude/ });
  expect(claudeButton.hasAttribute('disabled')).toBe(true);
  expect(claudeButton.getAttribute('aria-checked')).toBe('false');
  const reads = server.reads.length;
  await user.click(claudeButton);
  expect(server.reads).toHaveLength(reads);

  // the dollars say they are an estimate, and the chart marks where the cap changed
  const panel = within(screen.getByRole('region', { name: 'The picker, this week' }));
  expect(panel.getByText('Estimated dollars')).toBeTruthy();
  expect(panel.getByText('$0.310')).toBeTruthy();
  expect(panel.getByText(/not a bill/)).toBeTruthy();
  expect(screen.getByText('Cap 2.5 s → 4.0 s')).toBeTruthy();
  const bars = screen.getByRole('group', {
    name: 'Picker calls per day: answered, timed out and errored',
  });
  expect(
    within(bars)
      .getAllByRole('img')
      .some((column) => column.getAttribute('aria-label')?.includes('Cap 2.5 s → 4.0 s')),
  ).toBe(true);

  // another range reads again, still naming no account
  await user.click(screen.getByRole('radio', { name: 'Last week' }));
  await waitFor(() => {
    expect(server.reads).toContain(`/usage/tabs/rules?range=last&tz=${zone}`);
  });
});

// Medium tier (the Rules and picker tables and their side panels). Catches: the Never picked chip
// keeping a rule the picker did pick; a column that is off at first (Trigger) not turning on; a
// glob rule's panel not naming its patterns; and the calls of deleted agents vanishing from the
// per-agent table, so its rows stop adding up to the tiles.
test('Rules and picker narrows its rules, shows a column and opens rows and the deleted-agent row', async () => {
  const server = fakeRules();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=rules" />);
  const rules = await screen.findByRole('table', { name: 'Rule effectiveness' });

  // relevance rules the picker never picked
  const chips = within(screen.getByRole('group', { name: 'Filter Rule effectiveness' }));
  await user.click(chips.getByRole('button', { name: /Never picked/ }));
  expect(within(rules).queryByRole('row', { name: 'Never use any, open details' })).toBeNull();
  expect(within(rules).getByRole('row', { name: 'Old unused rule, open details' })).toBeTruthy();
  await user.click(chips.getByRole('button', { name: /Never picked/ }));
  expect(
    within(screen.getByRole('region', { name: 'Never picked, this week' })).getByText(
      'Old unused rule',
    ),
  ).toBeTruthy();

  // the trigger column is off at first
  expect(within(rules).queryByRole('columnheader', { name: /Trigger/ })).toBeNull();
  await user.click(
    within(screen.getByRole('region', { name: 'Rule effectiveness' })).getByRole('button', {
      name: /Columns/,
    }),
  );
  await user.click(await screen.findByRole('checkbox', { name: 'Trigger' }));
  expect(await within(rules).findByRole('columnheader', { name: /Trigger/ })).toBeTruthy();
  await user.keyboard('{Escape}');

  // a glob rule names its patterns
  await user.click(
    within(rules).getByRole('row', { name: 'Migrations are append only, open details' }),
  );
  const side = await screen.findByRole('complementary', {
    name: 'Migrations are append only details',
  });
  expect(within(side).getByText('server/migrations/**')).toBeTruthy();
  expect(within(side).getByText('No agent')).toBeTruthy();

  // the calls of agents since deleted are a row of their own
  const agents = screen.getByRole('table', { name: 'Picker calls per agent' });
  expect(within(agents).getByRole('row', { name: 'executor, open details' })).toBeTruthy();
  await user.click(within(agents).getByRole('row', { name: 'Deleted agents, open details' }));
  expect(
    await screen.findByText('These calls were made by agents that have since been deleted.'),
  ).toBeTruthy();
});
