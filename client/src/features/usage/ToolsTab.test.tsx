// cspell:words pytest
import type {
  UsageBashRow,
  UsageTestProject,
  UsageToolCall,
  UsageToolRow,
  UsageTools,
} from '@shared/validation/UsageTools';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  describedBy,
  Harness,
  json,
  onPhone,
  rangeOf,
  spread,
  usageTransport,
} from './usageTestKit';

afterEach(cleanup);

/*
 * The Tools tab's flow, with the network mocked at the HTTP boundary: the injected fetch answers
 * GET /usage/tabs/tools for each account and records each request's query.
 */

const seconds = (count: number): number => count * 1_000;

const call = (over: Partial<UsageToolCall> = {}): UsageToolCall => ({
  at: '2026-11-12T10:00:00.000Z',
  sessionId: 's1',
  agent: { id: 1, name: 'executor' },
  project: { id: 7, name: 'ai-hub' },
  ms: seconds(4),
  isError: false,
  label: 'bun run test',
  ...over,
});

const place = {
  sessionId: 's1',
  task: { id: 11, title: 'Socket client test suite' },
  round: 2,
  chat: { sessionId: 'c1', title: 'Planning the socket client' },
};

const project = (over: Partial<UsageTestProject>): UsageTestProject => ({
  projectId: 7,
  name: 'ai-hub',
  runs: 12,
  totalMs: seconds(1_080),
  ms: { avg: seconds(90), median: seconds(85), p95: seconds(130) },
  slowestMs: seconds(140),
  failureRate: 0.25,
  share: 0.4,
  perBucket: [seconds(100), seconds(500), seconds(480)],
  commands: [
    { key: 'bun run test', runs: 9, medianMs: seconds(90), slowestMs: seconds(140) },
    { key: 'green-check.sh', runs: 3, medianMs: seconds(40), slowestMs: seconds(50) },
  ],
  slowest: [
    {
      ...call({
        ms: seconds(140),
        isError: true,
        label: 'docker compose exec server bun run test',
      }),
      place,
    },
  ],
  ...over,
});

const tool = (over: Partial<UsageToolRow>): UsageToolRow => ({
  name: 'Bash',
  hub: false,
  calls: 700,
  totalMs: seconds(4_000),
  ms: { avg: seconds(6), median: seconds(2), p95: seconds(20) },
  errorRate: 0.06,
  share: 0.55,
  slowest: [call({ ms: seconds(120), label: 'bun install' })],
  perAgent: [
    { agent: { id: 1, name: 'executor' }, calls: 500, totalMs: seconds(3_000) },
    { agent: null, calls: 200, totalMs: seconds(1_000) },
  ],
  ...over,
});

const bash = (over: Partial<UsageBashRow>): UsageBashRow => ({
  group: 'bun run test',
  calls: 9,
  totalMs: seconds(800),
  ms: spread(seconds(90)),
  errorRate: 0.2,
  slowestLabel: 'docker compose exec server bun run test --filter slow',
  latest: [call({ ms: seconds(90), isError: true, label: 'bun run test --filter slow' })],
  ...over,
});

const claude: UsageTools = {
  range: rangeOf('week'),
  size: 'day',
  buckets: [
    { from: '2026-11-09T00:00:00.000Z', to: '2026-11-10T00:00:00.000Z' },
    { from: '2026-11-10T00:00:00.000Z', to: '2026-11-11T00:00:00.000Z' },
    { from: '2026-11-11T00:00:00.000Z', to: '2026-11-12T00:00:00.000Z' },
  ],
  tiles: {
    calls: { value: 1204, previous: 900 },
    toolMs: { value: seconds(5_400), previous: seconds(3_000) },
    callMs: seconds(7_200),
    wallMs: seconds(36_000),
    slowest: { name: 'mcp__hub__dispatch_agent', p95Ms: seconds(61), calls: 40 },
    errorRate: { value: 0.042, previous: 0.03 },
  },
  tests: [
    project({}),
    project({
      projectId: 8,
      name: 'api',
      runs: 4,
      totalMs: seconds(80),
      ms: spread(seconds(10)),
      slowestMs: seconds(20),
      commands: [{ key: 'pytest', runs: 4, medianMs: seconds(10), slowestMs: seconds(20) }],
    }),
  ],
  tools: [
    tool({}),
    tool({ name: 'mcp__hub__dispatch_agent', hub: true, calls: 40, share: 0.05, perAgent: [] }),
  ],
  bash: [bash({}), bash({ group: 'git status', calls: 30, slowestLabel: 'git status' })],
};

const vpm: UsageTools = {
  ...claude,
  tiles: { ...claude.tiles, calls: { value: 3, previous: null }, slowest: null },
  tests: [],
  tools: [tool({ name: 'Read', calls: 3 })],
  bash: [],
};

const fakeTools = (): ReturnType<typeof usageTransport> =>
  usageTransport((path, url) =>
    path === '/usage/tabs/tools'
      ? json(url.searchParams.get('accountId') === '2' ? vpm : claude)
      : undefined,
  );

// Medium tier (the Tools tab on a phone). Catches: a hub tool's card that a screen reader hears as a
// built-in because the Hub badge beside its name is outside the card's description.
test('on a phone, a hub tool card says Hub in its description and a built-in tool card does not', async () => {
  await onPhone(async () => {
    render(<Harness transport={fakeTools().transport} at="/usage?tab=tools" />);

    const list = await screen.findByRole('list', { name: 'Per tool' });
    const described = (name: string): string =>
      describedBy(within(list).getByRole('button', { name }));
    expect(described('mcp__hub__dispatch_agent, open details')).toContain('Hub');
    expect(described('Bash, open details')).not.toContain('Hub');
  });
});

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

// Medium tier (the Tools tab's flow). Catches: the tab not opening from the address or not reading
// with the account, range and zone; the tiles misreading time in tools against wall time and the
// slowest tool; the per-tool times read as a share of time in tools when overlapping calls add up
// to more; a project over a minute at the 95th percentile not kept by the Slow chip; and search or
// a column that is off at first (test time average) not changing a table.
test('Tools opens from the address, states the overlap rule, narrows to slow projects and shows a column', async () => {
  const server = fakeTools();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=tools" />);

  expect((await screen.findByRole('tab', { name: 'Tools' })).getAttribute('aria-selected')).toBe(
    'true',
  );
  const tests = await screen.findByRole('table', { name: 'Tests by project' });
  expect(server.reads).toContain(`/usage/tabs/tools?range=week&tz=${zone}&accountId=1`);
  const calls = within(screen.getByRole('region', { name: 'Tool calls' }));
  expect(calls.getByText('1,204')).toBeTruthy();
  expect(calls.getByText('+34%')).toBeTruthy();
  const inTools = within(screen.getByRole('region', { name: 'Time in tools' }));
  expect(inTools.getByText('1h 30m')).toBeTruthy();
  expect(inTools.getByText('15% of wall time')).toBeTruthy();
  const slowest = within(screen.getByRole('region', { name: 'Slowest tool' }));
  expect(slowest.getByText('dispatch_agent')).toBeTruthy();
  expect(slowest.getByText('p95 1m 1s')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Error rate' })).getByText('+1 pts'),
  ).toBeTruthy();

  // the per-tool times are each call's own, not a share of Time in tools
  expect(screen.getByText(/add up here to more than Time in tools/)).toBeTruthy();
  expect(screen.getByText(/a command with its runner further along is not counted/)).toBeTruthy();

  // the Slow chip keeps the project whose 95th percentile run is over a minute
  expect(within(tests).getByRole('row', { name: 'api, open details' })).toBeTruthy();
  const chips = within(screen.getByRole('group', { name: 'Filter Tests by project' }));
  await user.click(chips.getByRole('button', { name: /Slow/ }));
  expect(within(tests).queryByRole('row', { name: 'api, open details' })).toBeNull();
  expect(within(tests).getByRole('row', { name: 'ai-hub, open details' })).toBeTruthy();
  await user.click(chips.getByRole('button', { name: /Slow/ }));

  // search the tools, and the Hub chip beside a hub tool
  const tools = screen.getByRole('table', { name: 'Per tool' });
  expect(within(tools).getByText('Hub')).toBeTruthy();
  await user.click(screen.getByRole('searchbox', { name: 'Search tools' }));
  await user.paste('dispatch');
  expect(within(tools).queryByRole('row', { name: 'Bash, open details' })).toBeNull();
  await user.clear(screen.getByRole('searchbox', { name: 'Search tools' }));

  // average test time is off at first
  expect(within(tests).queryByRole('columnheader', { name: /Test time avg/ })).toBeNull();
  await user.click(
    within(screen.getByRole('region', { name: 'Tests by project' })).getByRole('button', {
      name: /Columns/,
    }),
  );
  await user.click(await screen.findByRole('checkbox', { name: 'Test time, average' }));
  expect(await within(tests).findByRole('columnheader', { name: /Test time avg/ })).toBeTruthy();
  await user.keyboard('{Escape}');
});

// Medium tier (the Tools tab's side panels and account switch). Catches: a project's row not
// listing its test commands and slowest runs; a tool's or a command group's row not listing its
// calls with their labels whole; and another account leaving the old account's figures or its open
// row on screen.
test('Tools rows list their commands and calls, and another account closes them', async () => {
  const server = fakeTools();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=tools" />);
  const tests = await screen.findByRole('table', { name: 'Tests by project' });

  await user.click(within(tests).getByRole('row', { name: 'ai-hub, open details' }));
  let side = await screen.findByRole('complementary', { name: 'ai-hub details' });
  expect(within(side).getByText('Its test commands, slowest median first')).toBeTruthy();
  expect(within(side).getByText('green-check.sh')).toBeTruthy();
  expect(within(side).getByText('9 runs · median 1m 30s · slowest 2m 20s')).toBeTruthy();
  expect(within(side).getByText('Socket client test suite, round 2')).toBeTruthy();
  expect(within(side).getByText('failed')).toBeTruthy();
  expect(within(side).getByText('docker compose exec server bun run test')).toBeTruthy();

  const bashTable = screen.getByRole('table', { name: 'Bash commands' });
  await user.click(within(bashTable).getByRole('row', { name: 'bun run test, open details' }));
  side = await screen.findByRole('complementary', { name: 'bun run test details' });
  expect(within(side).getByText(/^Its calls, newest first, the latest 1 of 9$/)).toBeTruthy();
  expect(within(side).getByText('bun run test --filter slow')).toBeTruthy();
  expect(within(side).getByText('error')).toBeTruthy();

  const tools = screen.getByRole('table', { name: 'Per tool' });
  await user.click(within(tools).getByRole('row', { name: 'Bash, open details' }));
  side = await screen.findByRole('complementary', { name: 'Bash details' });
  expect(within(side).getByText('bun install')).toBeTruthy();
  expect(within(side).getByText('No agent')).toBeTruthy();

  // another account reads its own figures and closes the open row
  await user.click(screen.getByRole('radio', { name: 'VPM Solutions' }));
  await waitFor(() => {
    expect(screen.queryByRole('row', { name: 'ai-hub, open details' })).toBeNull();
  });
  expect(server.reads).toContain(`/usage/tabs/tools?range=week&tz=${zone}&accountId=2`);
  expect(screen.queryByRole('complementary', { name: 'Bash details' })).toBeNull();
  expect((await screen.findAllByText('No test ran in this range.')).length).toBeGreaterThan(0);
});
