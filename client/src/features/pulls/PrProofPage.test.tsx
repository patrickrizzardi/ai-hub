import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import type { MergeApproval } from '@shared/validation/Project';

import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import type { DoorVerdict } from './api/queries';
import { pullListKeys } from './api/pullListQueries';
import { PrProofPage } from './PrProofPage';
import { sessionsReadFake } from '../sessions/sessionsReadFake';

/*
 * The PR proof page through the real component tree, the network mocked at the HTTP boundary: the
 * verdict, the paths the PR touched and which drives visited them, the CI line, the video of a drive,
 * the older-head and no-drive states, and the first compute when the hub holds no verdict yet. The
 * page has no merge control: the hub merges, the page shows why it waits. Tier: Medium (a user flow).
 */

const NEWEST_HEAD = '9f3c2a1b4d5e6f708192a3b4c5d6e7f801234567';
const OLDER_HEAD = '4b71e0d9c8a7b6f5e4d3c2b1a09f8e7d6c5b4a39';
const DRIVE_ONE = '0a000000-0000-4000-8000-000000000001';
const DRIVE_TWO = '0a000000-0000-4000-8000-000000000002';
const RECORDING = '0b000000-0000-4000-8000-000000000001';

const verdictOf = (overrides: Partial<DoorVerdict>): DoorVerdict => ({
  projectId: 7,
  prNumber: 42,
  prTitle: 'Streak freeze',
  prBody: null,
  changedFiles: ['client/src/Today.tsx'],
  changedFileCount: 1,
  baseRef: 'main',
  headSha: NEWEST_HEAD,
  verdict: 'needsChief',
  reasons: [
    {
      kind: 'door',
      text: 'One-way door: db/migrations/0042_streaks.sql',
      subjects: ['db/migrations/0042_streaks.sql'],
    },
    {
      kind: 'undrivenEntry',
      text: '1 touched path was not driven on this head',
      subjects: ['billing.plan'],
    },
  ],
  waivedKinds: [],
  ci: {
    checks: [
      { name: 'unit', verdict: 'pass' },
      { name: 'lint', verdict: 'pass' },
    ],
    running: 0,
  },
  touchedEntries: [
    { id: 'habits.today', title: 'Today list', fileCount: 3, drivenBy: [DRIVE_ONE] },
    { id: 'billing.plan', title: 'Billing plan', fileCount: 2, drivenBy: [] },
  ],
  drives: [
    {
      id: DRIVE_ONE,
      kind: 'script',
      status: 'finished',
      sessionId: null,
      startedAt: '2026-12-08T10:00:00.000Z',
      endedAt: '2026-12-08T10:01:42.000Z',
      artifactId: RECORDING,
      routes: [{ route: '/today', at: '2026-12-08T10:00:20.000Z' }],
    },
    {
      id: DRIVE_TWO,
      kind: 'manual',
      status: 'abandoned',
      sessionId: null,
      startedAt: '2026-12-08T10:05:00.000Z',
      endedAt: null,
      artifactId: null,
      routes: [],
    },
  ],
  computedAt: '2026-12-08T10:10:00.000Z',
  ...overrides,
});

interface Hub {
  readonly transport: Transport;
  readonly computes: () => number;
}

const listOf = (headSha: string): unknown => ({
  projectId: 7,
  name: 'orchard',
  slug: 'acme/orchard',
  state: 'ok',
  error: null,
  closedTruncated: false,
  pulls: [{ number: 42, headSha }],
});

const fakeHub = (
  stored: Array<DoorVerdict>,
  computed: DoorVerdict | null = null,
  listedHeadSha: string | null = null,
  merge: MergeApproval = 'gated',
): Hub => {
  let computeCalls = 0;
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return {
    computes: () => computeCalls,
    transport: {
      openSocket: null,
      fetch: async (input) => {
        await Promise.resolve();
        const path = input.replace(/^\/api\/v1/, '');
        if (path === '/projects/7/pulls' && listedHeadSha !== null) {
          return json(listOf(listedHeadSha));
        }
        if (path === '/projects/7/pulls/42/door-verdicts') {
          return json(stored);
        }
        if (path === '/projects/7/pulls/42/door-verdict') {
          computeCalls += 1;
          return computed === null
            ? json({ error: 'GitHub is not reachable' }, 502)
            : json(computed);
        }
        if (path === `/artifacts/${RECORDING}`) {
          return json({
            id: RECORDING,
            frames: [
              { id: 'f1', label: 'Drive video', kind: 'video', content: 'media-1', repo: null },
            ],
            proof: null,
            chat: { sessionId: null, ended: true },
          });
        }
        if (path === '/artifacts/') {
          return json({ artifacts: [] });
        }
        if (path === '/projects') {
          return json([
            {
              id: 7,
              name: 'orchard',
              githubUrl: 'https://github.com/acme/orchard',
              gitApprovals: { merge },
            },
          ]);
        }
        if (path === '/agents') {
          return json([]);
        }
        if (path.startsWith('/sessions?')) {
          return json(sessionsReadFake([], new URLSearchParams(path.slice('/sessions?'.length))));
        }
        return json({ error: `No fake route for ${path}` }, 404);
      },
    },
  };
};

beforeAll(() => {
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('min-width: 1024px'),
      media: query,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
    }),
  });
});

afterAll(() => {
  Reflect.deleteProperty(globalThis, 'matchMedia');
});

afterEach(cleanup);

const newClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

const Harness = ({
  transport,
  address = '/projects/7/pulls/42',
  client = newClient(),
}: {
  readonly transport: Transport;
  readonly address?: string;
  readonly client?: QueryClient;
}): ReactElement => (
  <QueryClientProvider client={client}>
    <TransportProvider transport={transport}>
      <MemoryRouter initialEntries={[address]}>
        <Routes>
          <Route path="/projects/:projectId/pulls/:number" element={<PrProofPage />} />
        </Routes>
      </MemoryRouter>
    </TransportProvider>
  </QueryClientProvider>
);

// Bug: the verdict shows without why, an undriven path reads as covered, a drive that never
// finished counts as proof, a passed CI lists every check by name, or the page grows a merge control.
test('the newest head shows the door verdict, the touched paths, the drive video and a collapsed CI', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub([verdictOf({})]);
  render(<Harness transport={hub.transport} />);

  const verdict = await screen.findByRole('region', { name: 'Merge verdict' });
  expect(within(verdict).getByText('Needs Chief')).toBeDefined();
  expect(within(verdict).getByText('One-way door: db/migrations/0042_streaks.sql')).toBeDefined();
  expect(within(verdict).getByText('1 of 2 paths driven')).toBeDefined();
  expect(
    within(verdict).getByText(/The hub holds the merge until every front-end path is driven/),
  ).toBeDefined();
  expect(screen.queryByRole('button', { name: /merge/i })).toBeNull();
  expect(screen.getByRole('heading', { name: 'PR #42 · Streak freeze' })).toBeDefined();
  expect(screen.getByText('9f3c2a1')).toBeDefined();

  const coverage = screen.getByRole('region', { name: 'Coverage' });
  expect(within(coverage).getByText('Undriven paths · 1')).toBeDefined();
  expect(within(coverage).getAllByText('Billing plan')).toHaveLength(2);
  expect(within(coverage).getByText('visited by D1')).toBeDefined();

  expect(screen.getByText('Scripted')).toBeDefined();
  expect(screen.getByText('Per-action, not counted')).toBeDefined();
  expect((await screen.findByLabelText('Drive D1')).getAttribute('src')).toBe(
    '/api/v1/media/proof/media-1',
  );

  const ci = screen.getByRole('region', { name: 'CI' });
  expect(within(ci).getByText('CI passed')).toBeDefined();
  expect(within(ci).queryByText('unit')).toBeNull();
  await user.click(within(ci).getByRole('button', { name: /Show checks/ }));
  expect(within(ci).getByText('unit')).toBeDefined();

  await user.click(
    within(screen.getByRole('region', { name: 'Drives' })).getByRole('button', { name: /D2/ }),
  );
  expect(await screen.findByText('No recording')).toBeDefined();
  expect(within(coverage).queryByText('visited by D2')).toBeNull();
});

// Bug: an older head is shown as if it were the newest, hiding that the proof is for code the PR has left.
test('an older head is marked and links to the newest', async () => {
  const hub = fakeHub([
    verdictOf({}),
    verdictOf({ headSha: OLDER_HEAD, verdict: 'noProof', drives: [] }),
  ]);
  render(<Harness transport={hub.transport} address="/projects/7/pulls/42?head=4b71e0d" />);

  const notice = await screen.findByRole('status');
  expect(within(notice).getByText(/A newer head is stored: 9f3c2a1/)).toBeDefined();
  expect(notice.textContent).toContain('replaced when a drive on 9f3c2a1 finishes');
  expect(screen.getByText('new push')).toBeDefined();
  expect(
    within(notice).getByRole('link', { name: 'Show the newest head' }).getAttribute('href'),
  ).toBe('/projects/7/pulls/42');
  expect(await screen.findByText('No drives on 4b71e0d yet')).toBeDefined();
});

// Bug: opening the page with no stored verdict shows nothing, or computes again on every render.
test('with no stored verdict the page computes one once, and a failed compute can be tried again', async () => {
  const user = userEvent.setup({ delay: null });
  const failing = fakeHub([]);
  render(<Harness transport={failing.transport} />);

  expect(await screen.findByText(/The proof of PR #42 didn’t load/)).toBeDefined();
  expect(failing.computes()).toBe(1);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/The proof of PR #42 didn’t load/)).toBeDefined();
  expect(failing.computes()).toBe(2);
  cleanup();

  const working = fakeHub([], verdictOf({ verdict: 'wouldAutoMerge', reasons: [] }));
  render(<Harness transport={working.transport} />);
  expect(await screen.findByText('Would auto-merge')).toBeDefined();
  expect(working.computes()).toBe(1);
});

// The pull list the user came from holds the PR's current head.
const listHolding = (headSha: string): QueryClient => {
  const client = newClient();
  client.setQueryData(pullListKeys.ofProject(7), listOf(headSha));
  return client;
};

// Bug: opening a PR whose stored verdict is for a head it has since left shows the old head's
// verdict as the PR's, or recomputes one that is already current.
test('opening a PR whose newest stored verdict is for an older head computes the current one, and a current one is left alone, even opened by its own address with no list cached', async () => {
  const stale = fakeHub(
    [verdictOf({ headSha: OLDER_HEAD, verdict: 'noProof' })],
    verdictOf({ verdict: 'wouldAutoMerge', reasons: [] }),
  );
  render(<Harness transport={stale.transport} client={listHolding(NEWEST_HEAD)} />);
  expect(await screen.findByText('Would auto-merge')).toBeDefined();
  expect(stale.computes()).toBe(1);
  cleanup();

  const current = fakeHub([verdictOf({})]);
  render(<Harness transport={current.transport} client={listHolding(NEWEST_HEAD)} />);
  expect(await screen.findByText('Needs Chief')).toBeDefined();
  expect(current.computes()).toBe(0);
  cleanup();

  const direct = fakeHub(
    [verdictOf({ headSha: OLDER_HEAD, verdict: 'noProof' })],
    verdictOf({ verdict: 'wouldAutoMerge', reasons: [] }),
    NEWEST_HEAD,
  );
  render(<Harness transport={direct.transport} />);
  expect(await screen.findByText('Would auto-merge')).toBeDefined();
  expect(direct.computes()).toBe(1);
});

test('Medium: a one-way door labelled Needs Chief under never ask, where the hub merges it itself: reads Merges itself there and Needs Chief under gated and always ask', async () => {
  const labelUnder = async (merge: MergeApproval): Promise<string> => {
    const hub = fakeHub([verdictOf({})], null, null, merge);
    render(<Harness transport={hub.transport} />);
    const verdict = await screen.findByRole('region', { name: 'Merge verdict' });
    const text = await within(verdict).findByText(/^(Needs Chief|Merges itself)$/);
    const label = text.textContent;
    cleanup();
    return label;
  };
  expect(await labelUnder('never')).toBe('Merges itself');
  expect(await labelUnder('gated')).toBe('Needs Chief');
  expect(await labelUnder('always')).toBe('Needs Chief');
});

test('an address that names no pull request says so', async () => {
  const hub = fakeHub([]);
  render(<Harness transport={hub.transport} address="/projects/7/pulls/abc" />);
  expect(await screen.findByText('This address names no pull request')).toBeDefined();
});

test('Medium: a waived kind read as passed or n/a is shown with its reason as waived', async () => {
  const hub = fakeHub([
    verdictOf({ waivedKinds: [{ id: 'typecheck', reason: 'no Windows runner' }] }),
  ]);
  render(<Harness transport={hub.transport} />);

  const waived = await screen.findByRole('region', { name: 'Waived by Chief' });
  expect(waived.textContent).toContain('typecheck waived: no Windows runner');
});

// Bug: a missing feature map reads as "nothing touched", so a PR with no way to be driven looks harmless.
test('a missing feature map shows the hub’s reason where the touched paths would be', async () => {
  const hub = fakeHub([
    verdictOf({
      verdict: 'noProof',
      reasons: [{ kind: 'map', text: 'The repository has no feature-map.json', subjects: [] }],
      touchedEntries: [],
      drives: [],
    }),
  ]);
  render(<Harness transport={hub.transport} />);

  const coverage = await screen.findByRole('region', { name: 'Coverage' });
  expect(within(coverage).getByText('The repository has no feature-map.json')).toBeDefined();
  expect(within(coverage).queryByText('No feature-map path is touched by this PR.')).toBeNull();
});

// Bug: a server-only PR, which no drive can prove, shows an empty drive panel and a CI line that
// reads like a failure, so the owner has nothing to judge it by.
test('a PR touching no feature-map path shows its summary, testing and files, and says why there is no CI', async () => {
  const hub = fakeHub([
    verdictOf({
      verdict: 'noProof',
      reasons: [],
      touchedEntries: [],
      drives: [],
      ci: { checks: [], running: 0 },
      prBody:
        '## Summary\nCuts GitHub reads.\n\n## Testing\nRan the affected tests.\n\n## Other\nHidden.',
      changedFiles: ['server/modules/github/pulls.ts', 'server/test/pulls.test.ts'],
      changedFileCount: 2,
    }),
  ]);
  render(<Harness transport={hub.transport} />);

  const summary = await screen.findByRole('region', { name: 'Summary' });
  expect(within(summary).getByText('Cuts GitHub reads.')).toBeDefined();
  expect(
    within(screen.getByRole('region', { name: 'Testing' })).getByText('Ran the affected tests.'),
  ).toBeDefined();
  expect(screen.queryByText('Hidden.')).toBeNull();
  const files = screen.getByRole('region', { name: 'Changed files' });
  expect(within(files).getByText('server/modules/github/pulls.ts')).toBeDefined();
  expect(screen.getByText(/No screen changes in this PR/)).toBeDefined();
  expect(screen.queryByText(/No drives on/)).toBeNull();
  expect(screen.queryByText(/counts as undriven/)).toBeNull();
  expect(
    within(screen.getByRole('region', { name: 'CI' })).getByText('This project has no CI yet.'),
  ).toBeDefined();
});

// Bug: the PR-content panel replaces the drive panel for a PR that does touch a feature-map path.
test('a PR touching a feature-map path still shows the drive panel and no no-drive-needed line', async () => {
  const hub = fakeHub([verdictOf({ drives: [] })]);
  render(<Harness transport={hub.transport} />);
  expect(await screen.findByText('No drives on 9f3c2a1 yet')).toBeDefined();
  expect(screen.getByText(/every touched path counts as undriven/)).toBeDefined();
  expect(screen.queryByText(/No screen changes in this PR/)).toBeNull();
});
