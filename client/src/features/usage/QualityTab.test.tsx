import type {
  QualityCard,
  QualityLens,
  QualityWorker,
  RecurringFinding,
  UsageQuality,
} from '@shared/validation/UsageCards';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';

import {
  agentRow,
  agentsLens,
  describedBy,
  Harness,
  json,
  onPhone,
  rangeOf,
  spread,
  usageTransport,
} from './usageTestKit';

beforeEach(() => {
  setSystemTime(new Date('2026-11-13T15:00:00.000Z'));
});

afterEach(() => {
  setSystemTime();
  cleanup();
});

const card = (over: Partial<QualityCard>): QualityCard => ({
  id: 11,
  title: 'Board column drag',
  plan: 'Board',
  rounds: 4,
  findings: 7,
  status: 'done',
  waitsOnOwner: false,
  ...over,
});

const worker = (key: string, name: string, over: Partial<QualityWorker> = {}): QualityWorker => ({
  key,
  name,
  tasks: 6,
  done: 5,
  firstPass: 0.2,
  byRound2: 0.8,
  needsOwner: 0,
  rounds: spread(2.5),
  findings: { total: 11, perTask: spread(1.8) },
  toPassSecs: spread(11_000),
  workerTokens: { total: 12_000_000, perTask: spread(2_000_000) },
  cards: [],
  moreCards: 0,
  ...over,
});

const lens = (name: string, agent: string, over: Partial<QualityLens> = {}): QualityLens => ({
  lens: name,
  agents: [agent],
  runs: 19,
  finished: 18,
  findings: 13,
  perRun: 0.72,
  foundAny: 0.56,
  rounds: 1.7,
  inRound1: 0.77,
  tokens: 5_900_000,
  secs: 7_200,
  tokensPerFinding: 457_000,
  findingsPerMTokens: 2.2,
  common: [
    { text: 'Missing await on a db call', times: 6 },
    { text: 'Error swallowed in a catch with no log', times: 3 },
  ],
  moreCommon: 0,
  ...over,
});

const recurring = (over: Partial<RecurringFinding>): RecurringFinding => ({
  text: 'Missing await on a db call',
  reviewer: { id: 57, name: 'code-reviewer' },
  worker: { id: 54, name: 'executor' },
  times: 5,
  tasks: 4,
  firstAt: '2026-11-09T09:45:00.000Z',
  lastAt: '2026-11-10T13:55:00.000Z',
  perWeek: [1, 1, 0, 5],
  change: 3,
  definitionChange: {
    at: '2026-11-03T09:15:00.000Z',
    reason: 'Tell executor to await every db call.',
  },
  raised: [
    { task: { id: 12, title: 'Bulk role preview' }, round: 1, at: '2026-11-10T13:55:00.000Z' },
  ],
  moreRaised: 0,
  ...over,
});

const claude: UsageQuality = {
  range: rangeOf('week'),
  tiles: {
    firstPass: { value: 0.375, previous: 0.5 },
    done: { value: 8, previous: 2 },
    roundsPerTask: { value: 2.5, previous: 2 },
    findingsPerTask: { value: 2.4, previous: 2 },
    reviewToPassSecs: { value: 12_060, previous: null },
  },
  workers: [
    worker('1', 'executor', {
      cards: [
        card({}),
        card({
          id: 12,
          title: 'Dark-mode focus ring',
          rounds: 5,
          findings: 2,
          waitsOnOwner: true,
          status: 'blocked',
        }),
      ],
    }),
    worker('2', 'author', { tasks: 3, needsOwner: 1 }),
  ],
  reviewers: [lens('code', 'code-reviewer'), lens('a11y', 'a11y', { findings: 6 })],
  recurring: [
    recurring({}),
    recurring({
      text: 'Icon button has no label',
      reviewer: { id: 62, name: 'a11y' },
      worker: { id: 64, name: 'author' },
      times: 2,
      perWeek: [0, 0, 1, 1],
      change: 2,
      definitionChange: null,
    }),
  ],
};

const vpm: UsageQuality = {
  ...claude,
  tiles: {
    firstPass: { value: null, previous: null },
    done: { value: 0, previous: 0 },
    roundsPerTask: { value: null, previous: null },
    findingsPerTask: { value: null, previous: null },
    reviewToPassSecs: { value: null, previous: null },
  },
  workers: [worker('4', 'planner', { tasks: 1 })],
  reviewers: [],
  recurring: [],
};

const fakeQuality = (): ReturnType<typeof usageTransport> =>
  usageTransport((path, url) => {
    const second = url.searchParams.get('accountId') === '2';
    if (path === '/usage/tabs/quality') {
      return json(second ? vpm : claude);
    }
    if (path === '/usage/rows' && url.searchParams.get('lens') === 'agents') {
      return json(
        agentsLens(
          second
            ? [agentRow(4, 'planner')]
            : [
                agentRow(1, 'executor', { model: 'opus' }),
                agentRow(2, 'author', { model: 'haiku' }),
                agentRow(57, 'code-reviewer', { model: 'sonnet' }),
                agentRow(62, 'a11y', { model: 'haiku' }),
              ],
        ),
      );
    }
    return undefined;
  });

const zone = encodeURIComponent(new Intl.DateTimeFormat().resolvedOptions().timeZone);

test("Medium: Quality opens from the address, shows its tiles, narrows and shows a column (catches: the tab not opening from the address or not reading with the account, range and zone; the first-pass tile misreading its rate or its change in points; and search, a chip, the reviewer's model chip, or a column that is off at first (Done) not changing a table)", async () => {
  const server = fakeQuality();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=quality" />);

  expect((await screen.findByRole('tab', { name: 'Quality' })).getAttribute('aria-selected')).toBe(
    'true',
  );
  const workers = await screen.findByRole('table', { name: 'Rework per worker' });
  expect(server.reads).toContain(`/usage/tabs/quality?range=week&tz=${zone}&accountId=1`);
  const first = screen.getByRole('region', { name: 'First-pass rate' });
  expect(within(first).getByText('38%')).toBeTruthy();
  expect(within(first).getByText('of 8 done')).toBeTruthy();
  expect(within(first).getByText('−12 pts')).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Review to pass' })).getByText('3h 21m'),
  ).toBeTruthy();

  await user.click(screen.getByRole('button', { name: /Has cards waiting on you/ }));
  expect(within(workers).queryByRole('row', { name: 'executor, open details' })).toBeNull();
  expect(within(workers).getByRole('row', { name: 'author, open details' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /Has cards waiting on you/ }));
  await user.click(screen.getByRole('searchbox', { name: 'Search workers' }));
  await user.paste('exec');
  expect(within(workers).queryByRole('row', { name: 'author, open details' })).toBeNull();
  await user.clear(screen.getByRole('searchbox', { name: 'Search workers' }));

  const reviewers = screen.getByRole('table', { name: 'Reviewer yield' });
  await user.click(
    within(screen.getByRole('group', { name: 'Filter Reviewer yield' })).getByRole('button', {
      name: /Haiku/,
    }),
  );
  expect(within(reviewers).queryByRole('row', { name: 'code, open details' })).toBeNull();
  expect(within(reviewers).getByRole('row', { name: 'a11y, open details' })).toBeTruthy();

  expect(within(workers).queryByRole('columnheader', { name: /Done/ })).toBeNull();
  await user.click(
    within(screen.getByRole('region', { name: 'Rework per worker' })).getByRole('button', {
      name: /Columns/,
    }),
  );
  await user.click(await screen.findByRole('checkbox', { name: 'Done' }));
  expect(await within(workers).findByRole('columnheader', { name: /Done/ })).toBeTruthy();
  await user.keyboard('{Escape}');
});

test("Medium: Quality rows open their cards, findings and definition change, and another account closes them (catches: a worker's row not listing its cards with the one waiting on the owner; a reviewer's row not listing its most common findings; a recurring finding not carrying its definition change (the date and the change's own words) or, with none, not saying a direct edit leaves no marker; and another account leaving the old account's open row)", async () => {
  const server = fakeQuality();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=quality" />);
  const workers = await screen.findByRole('table', { name: 'Rework per worker' });

  await user.click(within(workers).getByRole('row', { name: 'executor, open details' }));
  let side = await screen.findByRole('complementary', { name: 'executor details' });
  expect(within(side).getByText('Board column drag')).toBeTruthy();
  expect(within(side).getByText('4 rd · 7 found')).toBeTruthy();
  expect(within(side).getByText('5 rd · 2 found')).toBeTruthy();
  expect(within(side).getByText('Board · waits on you')).toBeTruthy();

  await user.keyboard('{Escape}');
  await waitFor(() => {
    expect(document.activeElement).toBe(
      within(workers).getByRole('row', { name: 'executor, open details' }),
    );
  });

  await user.click(
    within(screen.getByRole('table', { name: 'Reviewer yield' })).getByRole('row', {
      name: 'code, open details',
    }),
  );
  side = await screen.findByRole('complementary', { name: 'code details' });
  expect(within(side).getByText('code-reviewer')).toBeTruthy();
  expect(within(side).getByText('Error swallowed in a catch with no log')).toBeTruthy();

  const findings = screen.getByRole('table', { name: 'Recurring findings' });
  await user.click(
    within(findings).getByRole('row', { name: 'Missing await on a db call, open details' }),
  );
  side = await screen.findByRole('complementary', { name: 'Missing await on a db call details' });
  expect(within(side).getByText(/executor’s definition changed/)).toBeTruthy();
  expect(within(side).getByText(/Tell executor to await every db call\./)).toBeTruthy();
  expect(
    within(side).getByText(/Raised 2 times in the weeks before that week, and 5 in it/),
  ).toBeTruthy();
  expect(within(side).getByText('Bulk role preview')).toBeTruthy();

  await user.click(
    within(findings).getByRole('row', { name: 'Icon button has no label, open details' }),
  );
  side = await screen.findByRole('complementary', { name: 'Icon button has no label details' });
  expect(within(side).getByText(/edited directly is not in the library’s history/)).toBeTruthy();

  await user.click(screen.getByRole('radio', { name: 'VPM Solutions' }));
  await waitFor(() => {
    expect(screen.getByRole('row', { name: 'planner, open details' })).toBeTruthy();
  });
  expect(server.reads).toContain(`/usage/tabs/quality?range=week&tz=${zone}&accountId=2`);
  expect(
    screen.queryByRole('complementary', { name: 'Icon button has no label details' }),
  ).toBeNull();
  expect(screen.queryByRole('row', { name: 'executor, open details' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'VPM Solutions' }));
});

test('Medium: on a phone, a Quality card reads its figures and focus returns to it when its details close (catches: a card whose figures a screen reader never hears (it names only the row), a card that drops the agent\'s model chip from what it says, a card that says "open details" when a press would close them, and the way back from a row\'s details leaving focus on the page instead of the card that opened them)', async () => {
  await onPhone(async () => {
    const server = fakeQuality();
    const user = userEvent.setup();
    render(<Harness transport={server.transport} at="/usage?tab=quality" />);

    const list = await screen.findByRole('list', { name: 'Rework per worker' });
    const executorCard = within(list).getByRole('button', { name: 'executor, open details' });
    expect(describedBy(executorCard)).toContain('Tasks 6, ');
    expect(describedBy(executorCard)).toContain('First pass 20%, ');
    expect(describedBy(executorCard)).toContain('opus · medium');
    expect(
      describedBy(within(list).getByRole('button', { name: 'author, open details' })),
    ).toContain('haiku · medium');

    await user.click(executorCard);
    const side = await screen.findByRole('complementary', { name: 'executor details' });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(side).getByRole('button', { name: 'Back to Quality' }),
      );
    });
    expect(within(list).getByRole('button', { name: 'executor, close details' })).toBeTruthy();

    await user.click(within(side).getByRole('button', { name: 'Back to Quality' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(list).getByRole('button', { name: 'executor, open details' }),
      );
    });
  });
});

test('Medium: when the accounts cannot be read, the failure is announced and no spinner is left beside it (catches: a spinner left turning beside the failure (the figure reads are never sent without the accounts), and a failure no screen reader is told of because it was not in a live region)', async () => {
  const server = usageTransport((path) =>
    path === '/usage/accounts' ? json({ error: 'The accounts could not be read' }, 500) : undefined,
  );
  render(<Harness transport={server.transport} at="/usage?tab=quality" />);

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toBe('The accounts could not be read');
  });
  expect(screen.queryByText('Loading quality')).toBeNull();
  expect(screen.queryByLabelText('Loading quality')).toBeNull();
});
