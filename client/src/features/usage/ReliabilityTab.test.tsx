import type {
  ReliabilityFigures,
  ReliabilityRow,
  ReliabilityRun,
  UsageReliability,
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

/*
 * The Reliability tab's flow, with the network mocked at the HTTP boundary: the injected fetch
 * answers GET /usage/tabs/reliability for each account and the Agents lens's rows (which give each
 * agent its model), and records each request's query.
 */

const figures = (over: Partial<ReliabilityFigures> = {}): ReliabilityFigures => ({
  runs: 10,
  finished: 10,
  failed: 0,
  stalled: 0,
  stopped: 0,
  interrupted: 0,
  running: 0,
  errorRate: 0,
  stopRate: 0,
  runSecs: spread(240),
  errorKind: null,
  otherKinds: 0,
  ...over,
});

const row = (id: number, name: string, over: Partial<ReliabilityFigures> = {}): ReliabilityRow => ({
  key: String(id),
  name,
  ...figures(over),
});

const run = (over: Partial<ReliabilityRun>): ReliabilityRun => ({
  agentId: 2,
  startedAt: '2026-10-14T12:00:00.000Z',
  endedAt: '2026-10-14T12:05:00.000Z',
  outcome: 'failed',
  errorKind: null,
  error: null,
  place: {
    sessionId: 's-1',
    task: { id: 7, title: 'Save returns the full row' },
    round: 2,
    chat: { sessionId: 's-root', title: null },
  },
  ...over,
});

// Claude: code-reviewer failed once and stalled twice, security was stopped, executor finished all
// of its runs, and three runs of sessions with no agent failed.
const claude: UsageReliability = {
  range: rangeOf('week'),
  tiles: {
    ended: { value: 219, previous: 86 },
    running: 5,
    errorRate: { value: 0.061, previous: 0.05 },
    stopRate: { value: 0.005, previous: 0.005 },
    runSecsP95: { value: 1_500, previous: 1_900 },
  },
  rows: [
    row(2, 'code-reviewer', {
      runs: 51,
      finished: 48,
      failed: 1,
      stalled: 2,
      errorRate: 0.061,
      errorKind: 'stall',
      otherKinds: 1,
    }),
    row(3, 'security', { runs: 7, finished: 6, stopped: 1, stopRate: 0.14 }),
    row(1, 'executor', { runs: 14, finished: 14, running: 2 }),
  ],
  noAgent: figures({ runs: 3, finished: 0, failed: 3, errorRate: 1, errorKind: 'service' }),
  errorKinds: [
    {
      kind: 'stall',
      meaning: 'The hub’s stall watchdog stopped it',
      runs: 2,
      agents: ['code-reviewer'],
      lastAt: '2026-10-14T12:00:00.000Z',
    },
    {
      kind: 'service',
      meaning: 'A service the project attaches would not start',
      runs: 3,
      agents: [],
      lastAt: '2026-10-13T12:00:00.000Z',
    },
    {
      kind: null,
      meaning: null,
      runs: 1,
      agents: ['code-reviewer'],
      lastAt: '2026-10-12T12:00:00.000Z',
    },
  ],
  terminalReasons: [
    {
      reason: 'completed',
      hasResult: true,
      meaning: 'The agent finished its turn',
      runs: 214,
      share: 0.98,
      agents: 14,
    },
    {
      reason: null,
      hasResult: false,
      meaning: 'No result was reported',
      runs: 5,
      share: 0.02,
      agents: 3,
    },
  ],
  unfinished: [
    run({ errorKind: 'stall', error: 'No output for 10 minutes', outcome: 'stalled' }),
    run({
      agentId: 3,
      outcome: 'stopped',
      startedAt: '2026-10-13T12:00:00.000Z',
      place: {
        sessionId: 's-2',
        task: null,
        round: null,
        chat: { sessionId: 's-2', title: 'Planning the sockets' },
      },
    }),
    run({ agentId: null, errorKind: 'service', startedAt: '2026-10-13T12:00:00.000Z' }),
  ],
  moreUnfinished: 0,
};

const vpm: UsageReliability = {
  ...claude,
  tiles: {
    ended: { value: 4, previous: null },
    running: 0,
    errorRate: { value: null, previous: null },
    stopRate: { value: 0, previous: null },
    runSecsP95: { value: 90, previous: null },
  },
  rows: [row(4, 'planner', { runs: 4, finished: 4 })],
  noAgent: figures({ runs: 0, finished: 0 }),
  errorKinds: [],
  terminalReasons: [],
  unfinished: [],
};

const fakeReliability = (): ReturnType<typeof usageTransport> =>
  usageTransport((path, url) => {
    const second = url.searchParams.get('accountId') === '2';
    if (path === '/usage/tabs/reliability') {
      return json(second ? vpm : claude);
    }
    if (path === '/usage/rows' && url.searchParams.get('lens') === 'agents') {
      return json(
        agentsLens(
          second
            ? [agentRow(4, 'planner')]
            : [
                agentRow(1, 'executor', { model: 'opus' }),
                agentRow(2, 'code-reviewer'),
                agentRow(3, 'security', { model: 'opus' }),
              ],
        ),
      );
    }
    return undefined;
  });

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

// Medium tier (the Reliability tab's flow). Catches: the tab not opening from the address or not
// reading with the account, range and zone; the tiles misreading a rate or the open runs; a run
// of a session with no agent vanishing from the per-agent table, so its rows stop adding up to the
// tiles; and search, a chip or a column turned on in the Columns menu not changing the table.
test('Reliability opens from the address, shows its tiles, narrows and shows a column', async () => {
  const server = fakeReliability();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=reliability" />);

  expect(
    (await screen.findByRole('tab', { name: 'Reliability' })).getAttribute('aria-selected'),
  ).toBe('true');
  const table = await screen.findByRole('table', { name: 'Per agent' });
  expect(server.reads).toContain(`/usage/tabs/reliability?range=week&tz=${zone}&accountId=1`);
  const ended = screen.getByRole('region', { name: 'Runs ended' });
  expect(within(ended).getByText('219')).toBeTruthy();
  expect(within(ended).getByText('5 running')).toBeTruthy();
  expect(within(ended).getByText('+155%')).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Error rate' })).getByText('6.1%')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Error rate' })).getByText('+1 pts'),
  ).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Run time' })).getByText('25m')).toBeTruthy();

  // the runs of sessions with no agent are a row of their own
  expect(within(table).getByRole('row', { name: 'No agent, open details' })).toBeTruthy();
  expect(
    within(within(table).getByRole('row', { name: 'code-reviewer, open details' })).getByText(
      'stall +1',
    ),
  ).toBeTruthy();

  // search, then the chip for agents that failed or stalled
  await user.click(screen.getByRole('searchbox', { name: 'Search agents' }));
  await user.paste('security');
  expect(within(table).queryByRole('row', { name: 'executor, open details' })).toBeNull();
  expect(within(table).getByRole('row', { name: 'security, open details' })).toBeTruthy();
  await user.clear(screen.getByRole('searchbox', { name: 'Search agents' }));
  await user.click(screen.getByRole('button', { name: /With errors/ }));
  expect(within(table).queryByRole('row', { name: 'security, open details' })).toBeNull();
  expect(within(table).getByRole('row', { name: 'code-reviewer, open details' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /With errors/ }));

  // Running is off at first
  expect(within(table).queryByRole('columnheader', { name: /Running/ })).toBeNull();
  await user.click(
    within(screen.getByRole('region', { name: 'Per agent' })).getByRole('button', {
      name: /Columns/,
    }),
  );
  await user.click(await screen.findByRole('checkbox', { name: 'Running' }));
  expect(await within(table).findByRole('columnheader', { name: /Running/ })).toBeTruthy();
  await user.keyboard('{Escape}');
});

// Medium tier (the Reliability tab's side panels). Catches: a row not listing its runs that did not
// finish with how they ended and why; an error kind's panel listing another kind's runs; and
// another account leaving the old account's figures or its open row on screen.
test('Reliability rows list their runs that did not finish, and another account closes them', async () => {
  const server = fakeReliability();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=reliability" />);
  const table = await screen.findByRole('table', { name: 'Per agent' });

  // an agent's row lists its runs that did not finish, with how and why
  await user.click(within(table).getByRole('row', { name: 'security, open details' }));
  let side = await screen.findByRole('complementary', { name: 'security details' });
  expect(within(side).getByText('Planning the sockets')).toBeTruthy();
  expect(within(side).getByText('stopped')).toBeTruthy();
  expect(within(side).queryByText(/Save returns the full row/)).toBeNull();
  await user.click(within(table).getByRole('row', { name: 'executor, open details' }));
  side = await screen.findByRole('complementary', { name: 'executor details' });
  expect(within(side).getByText('Every run in this range finished.')).toBeTruthy();

  // an error kind lists its own runs, the unclassified failures included in their own row
  const kinds = screen.getByRole('table', { name: 'Error kinds' });
  expect(within(kinds).getByRole('row', { name: 'Not classified, open details' })).toBeTruthy();
  await user.click(within(kinds).getByRole('row', { name: 'stall, open details' }));
  side = await screen.findByRole('complementary', { name: 'stall details' });
  expect(within(side).getByText('Save returns the full row, round 2')).toBeTruthy();
  expect(within(side).getByText(/No output for 10 minutes/)).toBeTruthy();
  expect(within(side).queryByText('Planning the sockets')).toBeNull();

  // the terminal reasons name a run with no result
  const terminal = screen.getByRole('table', { name: 'Terminal reasons' });
  expect(within(terminal).getByRole('row', { name: 'No result, open details' })).toBeTruthy();

  // another account reads its own figures and closes the open row
  await user.click(screen.getByRole('radio', { name: 'VPM Solutions' }));
  await waitFor(() => {
    expect(
      within(screen.getByRole('region', { name: 'Runs ended' })).getByText(/^None last week to/),
    ).toBeTruthy();
  });
  expect(server.reads).toContain(`/usage/tabs/reliability?range=week&tz=${zone}&accountId=2`);
  expect(screen.queryByRole('complementary', { name: 'stall details' })).toBeNull();
  expect(screen.getByRole('row', { name: 'planner, open details' })).toBeTruthy();
  expect(screen.queryByRole('row', { name: 'No agent, open details' })).toBeNull();
});
