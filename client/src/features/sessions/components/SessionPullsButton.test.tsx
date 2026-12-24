import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, spyOn, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

import type { SessionPullRow, SessionPulls } from '@shared/validation/SessionPulls';

import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import { SessionPullsButton } from './SessionPullsButton';

const SESSION_ID = 'session-parent';

const pullRow = (overrides: Partial<SessionPullRow> & { number: number }): SessionPullRow => ({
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
    status: 'pass',
    passed: 7,
    failed: 0,
    pending: 0,
    skipped: 0,
    headSha: 'a'.repeat(40),
    failedChecks: [],
  },
  syncedAt: '2026-12-24T10:00:00.000Z',
  proof: null,
  holdReason: null,
  openedBy: null,
  verdict: {
    kind: 'wouldAutoMerge',
    headSha: 'a'.repeat(40),
    computedAt: '2026-12-09T10:05:00.000Z',
    onOlderHead: false,
  },
  driveCount: 0,
  ruleSync: null,
  projectId: 7,
  projectName: 'Orchard',
  openedBySessionId: SESSION_ID,
  openedByAgent: 'Director',
  ...overrides,
});

const okProject = {
  projectId: 7,
  name: 'Orchard',
  slug: 'acme/orchard',
  state: 'ok',
  error: null,
  syncedAt: new Date().toISOString(),
  syncFailing: false,
} as const;

const withPulls = (pulls: ReadonlyArray<SessionPullRow>): SessionPulls => ({
  pulls: [...pulls],
  projects: [okProject],
});

const ownPull = pullRow({ number: 42, title: 'Streak freeze', driveCount: 1 });
const draftPull = pullRow({
  number: 43,
  title: 'Calendar export',
  draft: true,
  openedBySessionId: 'session-child',
  openedByAgent: 'Frontend Engineer',
});
const failingPull = pullRow({
  number: 44,
  title: 'Weekly digest',
  ci: {
    status: 'fail',
    passed: 5,
    failed: 2,
    pending: 0,
    skipped: 0,
    headSha: 'a'.repeat(40),
    failedChecks: ['typecheck', 'e2e (chromium)'],
  },
});
const mergedPull = pullRow({
  number: 40,
  title: 'Tidy the tabs',
  state: 'merged',
  endedAt: '2026-12-08T09:00:00.000Z',
});

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const fakeHub = (answer: SessionPulls): { transport: Transport; reads: () => number } => {
  let served = 0;
  return {
    reads: () => served,
    transport: {
      openSocket: null,
      fetch: async (input) => {
        await Promise.resolve();
        if (input !== `/api/v1/sessions/${SESSION_ID}/pulls`) {
          return new Response(JSON.stringify({ error: `No fake route for ${input}` }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          });
        }
        served += 1;
        return new Response(JSON.stringify(answer), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };
};

afterEach(cleanup);

const LocationProbe = (): ReactElement => (
  <output aria-label="Address">{useLocation().pathname}</output>
);

const Harness = ({ transport }: { readonly transport: Transport }): ReactElement => (
  <QueryClientProvider
    client={
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
    }
  >
    <TransportProvider transport={transport}>
      <MemoryRouter initialEntries={['/sessions/session-parent']}>
        <LocationProbe />
        <Routes>
          <Route path="*" element={<SessionPullsButton sessionId={SESSION_ID} />} />
        </Routes>
      </MemoryRouter>
    </TransportProvider>
  </QueryClientProvider>
);

test('Medium: the PRs popover opening on every PR, hiding a held one without saying so, or opening a row somewhere else than its proof: Ready to merge by default with the hidden ones named, Open and Merged one click away, a row to the proof and its own GitHub link', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub(withPulls([ownPull, draftPull, failingPull, mergedPull]));
  render(<Harness transport={hub.transport} />);

  const button = await screen.findByRole('button', {
    name: '3 open pull requests this session opened',
  });
  await user.click(button);

  const menu = await screen.findByRole('menu', { name: 'Pull requests of this session' });
  expect(screen.getByRole('radio', { name: /Ready to merge/ }).getAttribute('aria-checked')).toBe(
    'true',
  );
  const own = within(menu).getByRole('menuitem', { name: /Streak freeze/ });
  expect(own.textContent).toContain('Merging');
  expect(own.textContent).toContain('CI 7/7');
  expect(own.textContent).not.toContain('drive');
  expect(own.textContent).not.toContain('by Director');
  expect(within(menu).queryByRole('menuitem', { name: /Calendar export/ })).toBeNull();
  expect(
    within(menu).getByText('2 more open, not ready: 1 draft, 1 held or waiting on CI.'),
  ).toBeDefined();

  await user.click(within(menu).getByRole('menuitem', { name: /Show all open/ }));
  expect(screen.getByRole('radio', { name: /^Open/ }).getAttribute('aria-checked')).toBe('true');
  const draft = within(menu).getByRole('menuitem', { name: /Calendar export/ });
  expect(draft.textContent).toContain('Draft · won’t merge');
  expect(draft.textContent).toContain('by Frontend Engineer');
  const failing = within(menu).getByRole('menuitem', { name: /Weekly digest/ });
  expect(failing.textContent).toContain('Held · CI failed');
  expect(
    within(failing).getByTitle('CI failed, 2 checks: typecheck, e2e (chromium)'),
  ).toBeDefined();
  expect(within(menu).getByRole('link', { name: 'View #43 in GitHub' }).getAttribute('href')).toBe(
    'https://github.com/acme/orchard/pull/43',
  );

  await user.click(screen.getByRole('radio', { name: /^Merged/ }));
  expect(within(menu).getByRole('menuitem', { name: /Tidy the tabs/ })).toBeDefined();
  expect(within(menu).queryByRole('menuitem', { name: /Streak freeze/ })).toBeNull();

  const opened = spyOn(window, 'open').mockImplementation(() => null);
  await user.click(within(menu).getByRole('menuitem', { name: /Tidy the tabs/ }));
  expect(opened).toHaveBeenCalledWith('/projects/7/pulls/40', '_blank', 'noopener,noreferrer');
  expect(screen.getByLabelText('Address').textContent).toBe('/sessions/session-parent');
  opened.mockRestore();
  expect(hub.reads()).toBe(1);
});

test('Medium: the PRs button hidden for a session with no PRs, or an empty popover reading like a failure: PRs 0 opens a popover that says what shows here', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub(withPulls([]));
  render(<Harness transport={hub.transport} />);

  await user.click(
    await screen.findByRole('button', { name: '0 open pull requests this session opened' }),
  );
  expect(await screen.findByText('No pull requests from this session yet')).toBeDefined();
  expect(screen.queryByRole('radio')).toBeNull();
});

test('Medium: a stale or failing sync greying the rows, hiding its age or asking for a retry the hub does by itself: the rows stay as stored under a quiet cue', async () => {
  const user = userEvent.setup({ delay: null });
  const failing: SessionPulls = {
    pulls: [ownPull],
    projects: [{ ...okProject, syncedAt: minutesAgo(40), syncFailing: true }],
  };
  render(<Harness transport={fakeHub(failing).transport} />);
  await user.click(
    await screen.findByRole('button', { name: '1 open pull request this session opened' }),
  );
  const note = (await screen.findByText(/Can.t reach GitHub, showing last known state/)).closest(
    '[role="status"]',
  ) as HTMLElement;
  expect(within(note).queryByRole('button')).toBeNull();
  expect(screen.getByRole('menuitem', { name: /Streak freeze/ }).textContent).toContain('Merging');
  cleanup();

  const stale: SessionPulls = {
    pulls: [ownPull],
    projects: [{ ...okProject, syncedAt: minutesAgo(40) }],
  };
  render(<Harness transport={fakeHub(stale).transport} />);
  await user.click(
    await screen.findByRole('button', { name: '1 open pull request this session opened' }),
  );
  expect(await screen.findByText('last synced 40 min ago')).toBeDefined();
  expect(screen.queryByText(/Can.t reach GitHub/)).toBeNull();
});
