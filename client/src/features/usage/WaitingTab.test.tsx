import type {
  UsageWaiting,
  WaitingBlock,
  WaitingFigures,
  WaitingRow,
} from '@shared/validation/UsageCards';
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
 * The Waiting tab's flow, with the network mocked at the HTTP boundary: the injected fetch answers
 * GET /usage/tabs/waiting for each account and the Agents lens's rows (which give each worker its
 * model), and records each request's query.
 */

const hours = (count: number): number => count * 3_600;

const nothing = { total: 0, perCard: spread(0) };

const figures = (over: Partial<WaitingFigures> = {}): WaitingFigures => ({
  cards: 4,
  done: 3,
  cycleSecs: spread(hours(30)),
  statuses: {
    queued: { total: hours(10), perCard: spread(hours(2)) },
    inProgress: { total: hours(4), perCard: spread(hours(1)) },
    needsReview: nothing,
    inReview: nothing,
    blockedOwner: { total: hours(40), perCard: spread(hours(10)) },
    blockedLead: nothing,
    backlog: { total: hours(8), perCard: spread(hours(2)) },
    parked: nothing,
  },
  ...over,
});

const row = (key: string, name: string, over: Partial<WaitingRow> = {}): WaitingRow => ({
  key,
  name,
  status: null,
  ...figures(),
  list: [],
  moreCards: 0,
  ...over,
});

const block = (over: Partial<WaitingBlock>): WaitingBlock => ({
  task: { id: 11, title: 'Socket client test suite' },
  plan: 'Session socket client',
  on: 'owner',
  reason: 'Still had findings after 3 rounds.',
  at: '2026-10-14T12:00:00.000Z',
  secs: hours(42),
  open: true,
  ...over,
});

// Claude: two workers and a worker-less card, two plans and a plan-less card, a block on the owner
// that is still open and one on the lead that ended, with the first card's history.
const claude: UsageWaiting = {
  range: rangeOf('week'),
  tiles: {
    waitingNow: {
      cards: 1,
      longest: {
        task: { id: 11, title: 'Socket client test suite' },
        since: '2026-10-14T12:00:00.000Z',
        secs: hours(42),
      },
    },
    blockedOnOwnerSecs: { value: hours(42), previous: hours(80) },
    cycleSecs: { value: hours(30), previous: hours(28) },
    finished: { value: 15, previous: 5 },
  },
  workers: [
    row('1', 'executor', {
      cards: 14,
      list: [
        {
          id: 11,
          title: 'Socket client test suite',
          status: 'blocked',
          cycleSecs: null,
          waitsOnOwner: true,
        },
        {
          id: 12,
          title: 'Reconnect with backoff',
          status: 'done',
          cycleSecs: hours(37),
          waitsOnOwner: false,
        },
      ],
    }),
    row('2', 'author', { cards: 2 }),
  ],
  noWorker: figures({ cards: 1, done: 0, cycleSecs: null }),
  plans: [
    row('5', 'Session socket client', { cards: 6, status: 'inProgress' }),
    row('6', 'Inbox page', { cards: 5, status: 'done' }),
  ],
  noPlan: figures({ cards: 2 }),
  blocks: [
    block({}),
    block({
      task: { id: 12, title: 'Reconnect with backoff' },
      on: 'lead',
      reason: 'Waits on the server’s ping interval',
      at: '2026-10-13T12:00:00.000Z',
      secs: hours(5),
      open: false,
    }),
  ],
  moreBlocks: 0,
  histories: {
    '11': [
      {
        fromStatus: null,
        toStatus: 'queued',
        actorKind: 'hub',
        actorName: null,
        note: null,
        at: '2026-10-10T09:00:00.000Z',
      },
      {
        fromStatus: 'inReview',
        toStatus: 'blocked',
        actorKind: 'agent',
        actorName: 'code-reviewer',
        note: 'Still had findings after 3 rounds.',
        at: '2026-10-14T12:00:00.000Z',
      },
    ],
    '12': [],
  },
  waitingOnOwner: [
    {
      task: { id: 11, title: 'Socket client test suite' },
      plan: 'Session socket client',
      since: '2026-10-14T12:00:00.000Z',
      secs: hours(42),
      reason: 'Still had findings after 3 rounds.',
    },
  ],
  finishedPerWeek: [
    { from: '2026-10-19T00:00:00.000Z', to: '2026-10-26T00:00:00.000Z', cards: 9 },
    { from: '2026-10-26T00:00:00.000Z', to: '2026-11-02T00:00:00.000Z', cards: 10 },
    { from: '2026-11-02T00:00:00.000Z', to: '2026-11-09T00:00:00.000Z', cards: 9 },
    { from: '2026-11-09T00:00:00.000Z', to: '2026-11-16T00:00:00.000Z', cards: 15 },
  ],
};

const vpm: UsageWaiting = {
  ...claude,
  tiles: {
    waitingNow: { cards: 0, longest: null },
    blockedOnOwnerSecs: { value: 0, previous: 0 },
    cycleSecs: { value: null, previous: null },
    finished: { value: 0, previous: 0 },
  },
  workers: [row('4', 'planner', { cards: 1 })],
  noWorker: null,
  plans: [],
  noPlan: null,
  blocks: [],
  histories: {},
  waitingOnOwner: [],
  finishedPerWeek: claude.finishedPerWeek.map((week) => ({ ...week, cards: 0 })),
};

const fakeWaiting = (): ReturnType<typeof usageTransport> =>
  usageTransport((path, url) => {
    const second = url.searchParams.get('accountId') === '2';
    if (path === '/usage/tabs/waiting') {
      return json(second ? vpm : claude);
    }
    if (path === '/usage/rows' && url.searchParams.get('lens') === 'agents') {
      return json(
        agentsLens(
          second
            ? [agentRow(4, 'planner')]
            : [agentRow(1, 'executor', { model: 'opus' }), agentRow(2, 'author')],
        ),
      );
    }
    return undefined;
  });

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

// Medium tier (the Waiting tab's flow). Catches: the tab not opening from the address or not
// reading with the account, range and zone; the tiles misreading the card that waits longest on the
// owner; cards of no worker or no plan vanishing from the tables; and search, a chip or a status
// column that is off at first (backlog) not changing a table.
test('Waiting opens from the address, shows its tiles, narrows and shows a column', async () => {
  const server = fakeWaiting();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=waiting" />);

  expect((await screen.findByRole('tab', { name: 'Waiting' })).getAttribute('aria-selected')).toBe(
    'true',
  );
  const workers = await screen.findByRole('table', { name: 'Per worker' });
  expect(server.reads).toContain(`/usage/tabs/waiting?range=week&tz=${zone}&accountId=1`);
  const now = screen.getByRole('region', { name: 'Waiting on you now' });
  expect(within(now).getByText('longest 42h 0m')).toBeTruthy();
  expect(within(now).getByText('Socket client test suite')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Cycle time' })).getByText('30h 0m'),
  ).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Cards finished' })).getByText('+200%'),
  ).toBeTruthy();
  expect(
    within(screen.getByRole('group', { name: 'Cards finished per week' })).getAllByRole('img'),
  ).toHaveLength(4);

  // cards of no worker and of no plan are rows of their own
  expect(within(workers).getByRole('row', { name: 'No worker, open details' })).toBeTruthy();
  const plans = screen.getByRole('table', { name: 'Per plan' });
  expect(within(plans).getByRole('row', { name: 'No plan, open details' })).toBeTruthy();

  // the chip for plans that are done, then a search of the workers
  const planChips = within(screen.getByRole('group', { name: 'Filter Per plan' }));
  await user.click(planChips.getByRole('button', { name: /Done/ }));
  expect(
    within(plans).queryByRole('row', { name: 'Session socket client, open details' }),
  ).toBeNull();
  expect(within(plans).getByRole('row', { name: 'Inbox page, open details' })).toBeTruthy();
  await user.click(planChips.getByRole('button', { name: /Done/ }));
  await user.click(screen.getByRole('searchbox', { name: 'Search workers' }));
  await user.paste('auth');
  expect(within(workers).queryByRole('row', { name: 'executor, open details' })).toBeNull();
  expect(within(workers).getByRole('row', { name: 'author, open details' })).toBeTruthy();
  await user.clear(screen.getByRole('searchbox', { name: 'Search workers' }));

  // backlog time is off at first
  expect(within(workers).queryByRole('columnheader', { name: /Backlog/ })).toBeNull();
  await user.click(
    within(screen.getByRole('region', { name: 'Per worker' })).getByRole('button', {
      name: /Columns/,
    }),
  );
  await user.click(await screen.findByRole('checkbox', { name: 'Backlog, average' }));
  expect(await within(workers).findByRole('columnheader', { name: /Backlog avg/ })).toBeTruthy();
  await user.keyboard('{Escape}');
});

// Medium tier (the Waiting tab's side panels). Catches: a worker's row not listing its cards; a
// block not leading to its card's history with who moved it and the note; and another account
// leaving the old account's figures or its open row on screen.
test('Waiting rows list their cards, a block leads to its card history, and another account closes them', async () => {
  const server = fakeWaiting();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=waiting" />);
  const workers = await screen.findByRole('table', { name: 'Per worker' });

  // a worker's row lists its cards
  await user.click(within(workers).getByRole('row', { name: 'executor, open details' }));
  let side = await screen.findByRole('complementary', { name: 'executor details' });
  expect(within(side).getByText('Reconnect with backoff')).toBeTruthy();
  expect(within(side).getByText('waits on you')).toBeTruthy();
  expect(within(side).getByText('Blocked on the lead, average')).toBeTruthy();

  // a block leads to its card's history: each move, who made it and the note
  const blocks = screen.getByRole('table', { name: 'Blocks, longest first' });
  await user.click(
    within(screen.getByRole('group', { name: 'Filter Blocks, longest first' })).getByRole(
      'button',
      {
        name: /On you/,
      },
    ),
  );
  expect(
    within(blocks).queryByRole('row', { name: 'Reconnect with backoff, open details' }),
  ).toBeNull();
  await user.click(
    within(blocks).getByRole('row', { name: 'Socket client test suite, open details' }),
  );
  side = await screen.findByRole('complementary', { name: 'Socket client test suite details' });
  expect(within(side).getByText('Queued')).toBeTruthy();
  expect(within(side).getByText('Hub')).toBeTruthy();
  expect(within(side).getByText('In review → Blocked')).toBeTruthy();
  expect(within(side).getByText('code-reviewer')).toBeTruthy();
  expect(within(side).getAllByText(/Still had findings after 3 rounds\./).length).toBeGreaterThan(
    0,
  );

  // another account reads its own figures and closes the open row
  await user.click(screen.getByRole('radio', { name: 'VPM Solutions' }));
  await waitFor(() => {
    expect(
      within(screen.getByRole('region', { name: 'Waiting on you now' })).getByText(
        'Nothing waits on you',
      ),
    ).toBeTruthy();
  });
  expect(server.reads).toContain(`/usage/tabs/waiting?range=week&tz=${zone}&accountId=2`);
  expect(
    screen.queryByRole('complementary', { name: 'Socket client test suite details' }),
  ).toBeNull();
  expect(screen.getByRole('row', { name: 'planner, open details' })).toBeTruthy();
  expect(screen.queryByRole('row', { name: 'No worker, open details' })).toBeNull();
});
