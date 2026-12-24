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
  syncedAt: null,
  syncFailing: false,
} as const;

const withPulls = (pulls: ReadonlyArray<SessionPullRow>): SessionPulls => ({
  pulls: [...pulls],
  projects: [okProject],
});

const ownPull = pullRow({ number: 42, title: 'Streak freeze', driveCount: 1 });
const belowPull = pullRow({
  number: 43,
  title: 'Calendar export',
  draft: true,
  driveCount: 2,
  openedBySessionId: 'session-child',
  openedByAgent: 'Frontend Engineer',
});

const githubDown: SessionPulls = {
  pulls: [ownPull],
  projects: [{ ...okProject, state: 'failed', error: 'GitHub refused it: Bad Gateway' }],
};

type Answer = SessionPulls | 'network down';

const fakeHub = (answers: ReadonlyArray<Answer>): { transport: Transport; reads: () => number } => {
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
        const answer = answers[Math.min(served, answers.length - 1)];
        served += 1;
        return answer === 'network down' || answer === undefined
          ? new Response(JSON.stringify({ error: 'GitHub is not reachable' }), {
              status: 502,
              headers: { 'content-type': 'application/json' },
            })
          : new Response(JSON.stringify(answer), {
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

test('Medium: the PRs button shows for a session with no PRs, hides the opener of a PR below the session, or opens a row somewhere else than its proof page: the count, the by-agent line only below, and a row to the proof', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub([withPulls([ownPull, belowPull])]);
  render(<Harness transport={hub.transport} />);

  const button = await screen.findByRole('button', {
    name: '2 open pull requests this session opened',
  });
  await user.click(button);

  const menu = await screen.findByRole('menu', { name: 'Open pull requests of this session' });
  const own = within(menu).getByRole('menuitem', { name: /Streak freeze/ });
  expect(own.textContent).toContain('1 drive');
  expect(own.textContent).not.toContain('by Director');
  const below = within(menu).getByRole('menuitem', { name: /Calendar export/ });
  expect(within(below).getByText('Draft')).toBeDefined();
  expect(below.textContent).toContain('2 drives');
  expect(below.textContent).toContain('by Frontend Engineer');
  expect(
    within(menu)
      .getByRole('menuitem', { name: /Orchard.s Git tab/ })
      .getAttribute('href'),
  ).toBe('/projects/7/git');

  const opened = spyOn(window, 'open').mockImplementation(() => null);
  await user.click(below);
  expect(opened).toHaveBeenCalledWith('/projects/7/pulls/43', '_blank', 'noopener,noreferrer');
  expect(screen.getByLabelText('Address').textContent).toBe('/sessions/session-parent');
  opened.mockRestore();
});

test('Medium: the PRs button shows for a session with no PRs, or a menu open shows the last read instead of reading GitHub again: absent with no PRs, and every open reads again', async () => {
  const user = userEvent.setup({ delay: null });
  const empty = fakeHub([withPulls([])]);
  const { unmount } = render(<Harness transport={empty.transport} />);
  await waitFor(() => expect(empty.reads()).toBe(1));
  expect(screen.queryByRole('button', { name: /pull request/ })).toBeNull();
  unmount();

  const hub = fakeHub([withPulls([ownPull]), withPulls([ownPull, belowPull])]);
  render(<Harness transport={hub.transport} />);
  await user.click(
    await screen.findByRole('button', { name: '1 open pull request this session opened' }),
  );
  expect(await screen.findByRole('menuitem', { name: /Calendar export/ })).toBeDefined();
  expect(hub.reads()).toBe(2);
});

test('Medium: a failed GitHub read drops the PRs already shown, or hides the failure: the rows stay under an alert with Try again', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub([withPulls([ownPull]), githubDown, withPulls([ownPull])]);
  render(<Harness transport={hub.transport} />);
  await user.click(
    await screen.findByRole('button', { name: '1 open pull request this session opened' }),
  );

  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText(/GitHub refused it: Bad Gateway/)).toBeDefined();
  expect(screen.getByRole('menuitem', { name: /Streak freeze/ })).toBeDefined();

  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByRole('menuitem', { name: /Streak freeze/ })).toBeDefined();
});
