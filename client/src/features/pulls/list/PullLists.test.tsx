import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

import type { ProjectPulls, PullRow } from '@shared/validation/PullList';
import type { MergeApproval } from '@shared/validation/Project';

import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import type { Project } from '../../library/api/types';
import { useAllPulls } from '../api/useAllPulls';
import { AllPullsPage } from './AllPullsPage';
import { ProjectPullList } from './ProjectPullList';

const pullRow = (overrides: Partial<PullRow> & { number: number }): PullRow => ({
  title: `Pull ${overrides.number}`,
  state: 'open',
  draft: false,
  updatedAt: '2026-12-09T10:00:00.000Z',
  endedAt: null,
  headSha: 'a'.repeat(40),
  htmlUrl: `https://github.com/acme/orchard/pull/${overrides.number}`,
  headRef: 'feature',
  baseRef: 'main',
  ci: {
    status: 'none',
    passed: 0,
    failed: 0,
    pending: 0,
    skipped: 0,
    headSha: '',
    failedChecks: [],
  },
  syncedAt: '2026-12-24T10:00:00.000Z',
  proof: null,
  holdReason: null,
  openedBy: null,
  verdict: null,
  driveCount: 0,
  ruleSync: null,
  ...overrides,
});

const orchard = { id: 7, name: 'Orchard', githubUrl: 'https://github.com/acme/orchard' } as Project;
const kettle = { id: 8, name: 'Kettle', githubUrl: 'https://github.com/acme/kettle' } as Project;

const orchardPulls: ProjectPulls = {
  projectId: 7,
  name: 'Orchard',
  slug: 'acme/orchard',
  state: 'ok',
  error: null,
  closedTruncated: false,
  syncedAt: '2026-12-24T10:00:00.000Z',
  syncFailing: false,
  pulls: [
    pullRow({
      number: 42,
      title: 'Streak freeze',
      driveCount: 2,
      verdict: {
        kind: 'needsChief',
        headSha: 'a'.repeat(40),
        computedAt: '2026-12-09T10:05:00.000Z',
        onOlderHead: false,
      },
    }),
    pullRow({ number: 43, title: 'Calendar export', draft: true }),
    pullRow({
      number: 44,
      title: 'Sync project rules from the hub',
      ruleSync: {
        rules: ['git-protocol', 'running-checks'],
        filesUrl: 'https://github.com/acme/orchard/pull/44/files',
      },
    }),
    pullRow({
      number: 30,
      title: 'Tidy the tabs',
      state: 'merged',
      endedAt: '2026-12-08T09:00:00.000Z',
    }),
  ],
};

const kettlePulls: ProjectPulls = {
  projectId: 8,
  name: 'Kettle',
  slug: 'acme/kettle',
  state: 'ok',
  error: null,
  closedTruncated: false,
  syncedAt: '2026-12-24T10:00:00.000Z',
  syncFailing: false,
  pulls: [pullRow({ number: 5, title: 'Boil faster' })],
};

const failedKettle: ProjectPulls = {
  ...kettlePulls,
  state: 'failed',
  error: 'GitHub refused it: Bad Gateway',
  pulls: [],
};

type Answers = Record<number, Array<ProjectPulls | 'network down'>>;

const fakeHub = (answers: Answers): Transport => {
  const served: Record<number, number> = {};
  return {
    openSocket: null,
    fetch: async (input) => {
      await Promise.resolve();
      const projectId = Number(/^\/api\/v1\/projects\/(\d+)\/pulls$/.exec(input)?.[1]);
      const queue = answers[projectId];
      if (queue === undefined) {
        return new Response(JSON.stringify({ error: `No fake route for ${input}` }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      const index = Math.min(served[projectId] ?? 0, queue.length - 1);
      served[projectId] = index + 1;
      const answer = queue[index];
      return answer === 'network down'
        ? new Response(JSON.stringify({ error: 'GitHub is not reachable' }), {
            status: 502,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify(answer), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
    },
  };
};

afterEach(cleanup);

const LocationProbe = (): ReactElement => (
  <output aria-label="Address">{useLocation().search}</output>
);

const AllPullsHarness = ({
  projects,
}: {
  readonly projects: ReadonlyArray<Project>;
}): ReactElement => {
  const all = useAllPulls(projects);
  return <AllPullsPage all={all} />;
};

const Harness = ({
  transport,
  address,
  children,
}: {
  readonly transport: Transport;
  readonly address: string;
  readonly children: ReactElement;
}): ReactElement => (
  <QueryClientProvider
    client={
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
    }
  >
    <TransportProvider transport={transport}>
      <MemoryRouter initialEntries={[address]}>
        <LocationProbe />
        <Routes>
          <Route path="*" element={children} />
        </Routes>
      </MemoryRouter>
    </TransportProvider>
  </QueryClientProvider>
);

test('Medium: the all-projects page drops a failed project silently, loses its rows when others answer, ignores the tab, project or search, or keeps a stale address: fan-out, a failed project that retries, tab, project and search', async () => {
  const user = userEvent.setup({ delay: null });
  const transport = fakeHub({ 7: [orchardPulls], 8: [failedKettle, kettlePulls] });
  render(
    <Harness transport={transport} address="/projects/pulls">
      <AllPullsHarness projects={[orchard, kettle]} />
    </Harness>,
  );

  const open = await screen.findByRole('list', { name: 'Open pull requests, all projects' });
  expect(within(open).getAllByRole('listitem')).toHaveLength(3);
  expect(within(open).getByText('Streak freeze')).toBeDefined();
  expect(within(open).getByRole('link', { name: /Streak freeze/ }).textContent).toContain(
    '2 drives',
  );
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText(/Kettle/)).toBeDefined();
  expect(within(alert).getByText(/GitHub refused it: Bad Gateway/)).toBeDefined();

  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await within(open).findByText('Boil faster')).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(within(open).getAllByRole('listitem')).toHaveLength(4);

  await user.click(screen.getByRole('button', { name: /Kettle/ }));
  expect(within(open).getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByLabelText('Address').textContent).toBe('?project=8');

  await user.click(screen.getByRole('button', { name: /All projects/ }));
  await user.type(screen.getByRole('searchbox', { name: 'Search pull requests' }), 'freeze');
  expect(within(open).getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByLabelText('Address').textContent).toBe('?q=freeze');

  await user.clear(screen.getByRole('searchbox', { name: 'Search pull requests' }));
  await user.click(screen.getByRole('radio', { name: /Merged/ }));
  const merged = screen.getByRole('list', { name: 'Merged pull requests, all projects' });
  expect(within(merged).getByText('Tidy the tabs')).toBeDefined();
  expect(screen.getByLabelText('Address').textContent).toBe('?prs=merged');
});

test("Medium: a project's Git tab opens a rules sync as a pull request proof, lists a draft as open, or ignores the address's tab: its rows link to the proof or to GitHub, and the address picks the tab", async () => {
  const user = userEvent.setup({ delay: null });
  const transport = fakeHub({ 7: [orchardPulls] });
  render(
    <Harness transport={transport} address="/projects/7?prs=merged">
      <ProjectPullList project={orchard} />
    </Harness>,
  );

  const merged = await screen.findByRole('table', { name: 'Merged pull requests' });
  expect(within(merged).getAllByRole('row')).toHaveLength(2);

  await user.click(screen.getByRole('radio', { name: /Open/ }));
  const open = screen.getByRole('table', { name: 'Open pull requests' });
  expect(within(open).getAllByRole('row')).toHaveLength(4);
  expect(within(open).getByText('Draft')).toBeDefined();
  expect(
    within(open)
      .getByRole('link', { name: /Streak freeze/ })
      .getAttribute('href'),
  ).toBe('/projects/7/pulls/42');
  const sync = within(open).getByRole('link', { name: /Rules from the hub/ });
  expect(sync.getAttribute('href')).toBe('https://github.com/acme/orchard/pull/44/files');
  expect(sync.getAttribute('target')).toBe('_blank');
  expect(screen.getByLabelText('Address').textContent).toBe('');
});

const greenPull = pullRow({
  number: 42,
  title: 'Streak freeze',
  ci: {
    status: 'pass',
    passed: 7,
    failed: 0,
    pending: 0,
    skipped: 0,
    headSha: 'a'.repeat(40),
    failedChecks: [],
  },
  proof: { driven: 2, total: 2 },
  verdict: {
    kind: 'needsChief',
    headSha: 'a'.repeat(40),
    computedAt: '2026-12-09T10:05:00.000Z',
    onOlderHead: false,
  },
});

test('Medium: a hub chip reading Needs you under never ask, where the hub merges the door itself: reads Merging there and Needs you under gated and always ask', async () => {
  const chipUnder = async (merge: MergeApproval): Promise<string> => {
    const pulls = fakeHub({ 7: [{ ...orchardPulls, pulls: [greenPull] }] });
    const transport: Transport = {
      openSocket: null,
      fetch: async (input, init) =>
        input === '/api/v1/projects'
          ? new Response(JSON.stringify([{ ...orchard, gitApprovals: { merge } }]), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          : pulls.fetch(input, init),
    };
    render(
      <Harness transport={transport} address="/projects/7">
        <ProjectPullList project={orchard} />
      </Harness>,
    );
    const table = await screen.findByRole('table', { name: 'Open pull requests' });
    const expected = merge === 'never' ? 'Merging' : 'Needs you';
    const chip = await within(table).findByText(expected);
    const label = chip.textContent;
    cleanup();
    return label;
  };
  expect(await chipUnder('never')).toBe('Merging');
  expect(await chipUnder('gated')).toBe('Needs you');
  expect(await chipUnder('always')).toBe('Needs you');
});

test('Medium: a failed read of one project shows as an empty list instead of a failure with a way to retry', async () => {
  const user = userEvent.setup({ delay: null });
  const transport = fakeHub({ 7: ['network down', orchardPulls] });
  render(
    <Harness transport={transport} address="/projects/7">
      <ProjectPullList project={orchard} />
    </Harness>,
  );

  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText(/Orchard.s pull requests could not be loaded/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('table', { name: 'Open pull requests' })).toBeDefined();
});

const CUT_WORDS = /more merged and closed pull requests than GitHub lists at once/;

test('Blocker: a cut merged and closed list shown without a word, or the notice on Open: says so on Merged and Closed, never on Open', async () => {
  const user = userEvent.setup({ delay: null });
  const transport = fakeHub({ 7: [{ ...orchardPulls, closedTruncated: true }] });
  render(
    <Harness transport={transport} address="/projects/7">
      <ProjectPullList project={orchard} />
    </Harness>,
  );

  await screen.findByRole('table', { name: 'Open pull requests' });
  expect(screen.queryByText(CUT_WORDS)).toBeNull();

  await user.click(screen.getByRole('radio', { name: /Merged/ }));
  expect(screen.getByText(/Orchard has more merged and closed/)).toBeDefined();

  await user.click(screen.getByRole('radio', { name: /Closed/ }));
  expect(screen.getByText(CUT_WORDS)).toBeDefined();
});

test('Blocker: the all-projects page not naming the cut projects: names only the cut ones, only on Merged and Closed', async () => {
  const user = userEvent.setup({ delay: null });
  const transport = fakeHub({ 7: [{ ...orchardPulls, closedTruncated: true }], 8: [kettlePulls] });
  render(
    <Harness transport={transport} address="/projects/pulls">
      <AllPullsHarness projects={[orchard, kettle]} />
    </Harness>,
  );

  await screen.findByRole('list', { name: 'Open pull requests, all projects' });
  expect(screen.queryByText(CUT_WORDS)).toBeNull();

  await user.click(screen.getByRole('radio', { name: /Merged/ }));
  expect(screen.getByText(/Orchard has more merged and closed/)).toBeDefined();
  expect(screen.queryByText(/Kettle has more/)).toBeNull();
});

test('Blocker: the project list showing only the first 10 open pull requests with no way to the rest: pages the Open tab, the oldest open pull request on the last page', async () => {
  const user = userEvent.setup({ delay: null });
  const manyOpen: ProjectPulls = {
    ...orchardPulls,
    pulls: [
      ...Array.from({ length: 25 }, (_, index) => pullRow({ number: 100 + index })),
      pullRow({ number: 363, title: 'Rework the checkout totals', draft: true }),
    ],
  };
  render(
    <Harness transport={fakeHub({ 7: [manyOpen] })} address="/projects/7">
      <ProjectPullList project={orchard} />
    </Harness>,
  );

  await screen.findByRole('table', { name: 'Open pull requests' });
  expect(screen.queryByText(/Rework the checkout totals/)).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Next page' }));
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByText(/Rework the checkout totals/)).toBeDefined();
});

test('Medium: the Git tab listing a held pull request as ready, or opening on a tab other than Open, or hiding that the sync failed: Ready to merge holds only the green one, Open stays the default, rows keep their state under a quiet cue', async () => {
  const user = userEvent.setup({ delay: null });
  const held = pullRow({
    number: 45,
    title: 'Weekly digest',
    ci: { ...greenPull.ci, status: 'fail', passed: 5, failed: 2, failedChecks: ['typecheck'] },
  });
  const transport = fakeHub({
    7: [
      {
        ...orchardPulls,
        syncFailing: true,
        pulls: [greenPull, held],
      },
    ],
  });
  render(
    <Harness transport={transport} address="/projects/7">
      <ProjectPullList project={orchard} />
    </Harness>,
  );

  const open = await screen.findByRole('table', { name: 'Open pull requests' });
  expect(within(open).getAllByRole('row')).toHaveLength(3);
  expect(within(open).getByText('Held · CI failed')).toBeDefined();
  expect(within(open).getByRole('link', { name: 'View #45 in GitHub' })).toBeDefined();
  expect(screen.getByText(/Can.t reach GitHub, showing last known state/)).toBeDefined();

  await user.click(screen.getByRole('radio', { name: /Ready to merge/ }));
  const ready = screen.getByRole('table', { name: 'Pull requests ready to merge' });
  expect(within(ready).getAllByRole('row')).toHaveLength(2);
  expect(within(ready).getByText('Needs you')).toBeDefined();
  expect(screen.getByLabelText('Address').textContent).toBe('?prs=ready');
});
