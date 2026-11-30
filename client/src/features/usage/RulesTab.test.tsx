import type { PickerAgent, RuleEffect, UsagePicker } from '@shared/validation/UsagePicker';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSettingsRoute } from '../settings/testServer';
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
    tokens: { value: 464_000, previous: 400_000 },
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

// Session naming's answer: 23 calls, none of the picker's rules, offers or agents
const naming: UsagePicker = {
  ...claude,
  purpose: 'session-title',
  tiles: {
    calls: { value: 23, previous: 17, answeredShare: { value: 0.96, previous: 1 } },
    timedOut: { value: 0, previous: 0, caps: [] },
    latencyMs: {
      average: { value: 1_400, previous: 1_500 },
      p95: { value: 2_600, previous: 2_700 },
    },
    picksPerCall: { value: null, previous: null },
    tokens: { value: 64_000, previous: 50_000 },
    pickedNone: { value: null, previous: null },
  },
  panel: {
    ...claude.panel,
    calls: 23,
    answered: 22,
    timedOut: 0,
    errored: 1,
    caps: [{ timeoutMs: 15_000, calls: 23, timedOut: 0, timeoutRate: 0 }],
    latencyMs: { average: 1_400, p95: 2_600 },
    tokens: { input: 420, cacheWrite: 0, cacheRead: 55_000, output: 242, total: 64_000 },
    tokensPerAnswered: { input: 20, cacheWrite: 0, cacheRead: 2_500, output: 11, total: 2_900 },
    offered: { picked: 0, offered: 0, rate: null },
    estimatedUsd: 0.02,
  },
  capChanges: [],
  agents: [],
  rules: [],
  neverPicked: [],
  alwaysByTokens: [],
};

const fakeRules = (
  namingAnswer: () => Response = () => json(naming),
): ReturnType<typeof usageTransport> => {
  const settings = fakeSettingsRoute();
  return usageTransport((path, url) => {
    if (path === '/usage/tabs/rules') {
      return url.searchParams.get('purpose') === 'session-title' ? namingAnswer() : json(claude);
    }
    const setting = settings(path, 'GET', undefined);
    if (setting !== undefined) {
      return setting;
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
};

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

// Medium tier (the "Haiku calls for" switch). Catches: choosing Session naming still reading the
// picker's figures (the request must carry purpose=session-title), the picker-only panels (Picks per
// call, the rule and agent tables) staying on screen for naming calls that have none, the switch's
// counts missing, naming that is off giving no sign that its calls are old, and a failed read of the
// naming calls leaving the picker's figures on screen under a naming switch.
test('Session naming shows only its own figures, holds the choice in the address, and says when it cannot be read', async () => {
  let namingFails = false;
  const server = fakeRules(() =>
    namingFails ? json({ error: 'The hub did not answer' }, 503) : json(naming),
  );
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=rules" />);

  // the picker is the tab as it was, with each purpose's calls on the switch
  expect(await screen.findByRole('table', { name: 'Rule effectiveness' })).toBeTruthy();
  const choice = within(screen.getByRole('radiogroup', { name: 'Haiku calls for' }));
  expect(await choice.findByRole('radio', { name: /Session naming\s*23/ })).toBeTruthy();
  expect(
    choice.getByRole('radio', { name: /Relevance picker\s*758/ }).getAttribute('aria-checked'),
  ).toBe('true');

  await user.click(choice.getByRole('radio', { name: /Session naming/ }));
  await waitFor(() => {
    expect(server.reads).toContain(`/usage/tabs/rules?purpose=session-title&range=week&tz=${zone}`);
  });

  // only the figures that apply: tokens instead of picks, no tables, no picker-only fact
  const tokensTile = within(await screen.findByRole('region', { name: 'Tokens' }));
  expect(tokensTile.getByText('64k')).toBeTruthy();
  expect(tokensTile.getByText('2.9k per answered call')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Naming calls' })).getByText('96% answered'),
  ).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Picks per call' })).toBeNull();
  expect(screen.queryByRole('table', { name: 'Rule effectiveness' })).toBeNull();
  expect(screen.queryByRole('table', { name: 'Picker calls per agent' })).toBeNull();
  const panel = within(screen.getByRole('region', { name: 'Session naming, this week' }));
  expect(panel.getByText('Timed out at the 15 s cap')).toBeTruthy();
  expect(panel.getByText('$0.020')).toBeTruthy();
  expect(panel.queryByText('Offered rules picked')).toBeNull();
  expect(
    screen.getByRole('group', { name: 'Naming calls per day: answered, timed out and errored' }),
  ).toBeTruthy();

  // naming is off by default, and these calls were made while it was on
  expect(await screen.findByText(/Naming is off now;/)).toBeTruthy();

  // the failure to read the naming calls shows alone, with the switch still in place
  namingFails = true;
  await user.click(screen.getByRole('radio', { name: 'Last week' }));
  await waitFor(() => {
    expect(
      screen.getAllByRole('alert').some((alert) => alert.textContent.includes('did not answer')),
    ).toBe(true);
  });
  expect(screen.queryByRole('region', { name: 'Tokens' })).toBeNull();
  expect(screen.getByRole('radio', { name: /Session naming/ }).getAttribute('aria-checked')).toBe(
    'true',
  );

  // back to the picker: its tables again, and the address names no purpose
  await user.click(screen.getByRole('radio', { name: /Relevance picker/ }));
  expect(await screen.findByRole('table', { name: 'Rule effectiveness' })).toBeTruthy();
});
