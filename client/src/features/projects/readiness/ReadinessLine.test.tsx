import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';
import type { AutoMergeReadiness, KindReadiness } from '@shared/validation/AutoMergeReadiness';

import type { Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import type { Project } from '../../library/api/types';
import { ReadinessLine } from './ReadinessLine';

const project = {
  id: 3,
  name: 'Orchard',
  githubUrl: 'https://github.com/chief/thrively',
  gitApprovals: { ...DEFAULT_GIT_APPROVALS, merge: 'gated' },
} as Project;

const covered = (id: string, group: KindReadiness['group'] = 'core'): KindReadiness => ({
  id,
  group,
  catches: `what ${id} catches`,
  state: 'covered',
  check: 'validate',
  defines: ['knip.json'],
});

const readyView: AutoMergeReadiness = {
  projectId: 3,
  state: 'ready',
  problems: [],
  baseRef: 'main',
  baseSha: '4e1a9c2'.padEnd(40, '0'),
  readAt: '2026-12-11T14:52:00.000Z',
  manifest: { state: 'found', problem: null, namedKinds: 3 },
  featureMap: { needed: false, state: 'ok' },
  missing: [],
  kinds: [covered('format'), covered('lint'), covered('ui-proof', 'webUi')],
};

const notReadyView: AutoMergeReadiness = {
  ...readyView,
  state: 'notReady',
  missing: ['manifest categories property-tests'],
  featureMap: { needed: true, state: 'missing' },
  kinds: [
    covered('format'),
    { id: 'infra-validators', group: 'core', catches: 'bad infra', state: 'na', reason: 'No IaC' },
    {
      id: 'property-tests',
      group: 'core',
      catches: 'rules that stop holding',
      state: 'missing',
      problem: 'not in verification.json: map it to a check, or mark it n/a with a reason',
    },
    covered('ui-proof', 'webUi'),
  ],
};

const hubAnswering = (answers: Array<AutoMergeReadiness | 'down'>): Transport => {
  let served = 0;
  return {
    openSocket: null,
    fetch: async () => {
      await Promise.resolve();
      const answer = answers[Math.min(served, answers.length - 1)];
      served += 1;
      return answer === 'down'
        ? new Response(JSON.stringify({ error: 'The hub could not reach GitHub' }), {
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

const Harness = ({ transport }: { readonly transport: Transport }): ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TransportProvider transport={transport}>
      <MemoryRouter>
        <ReadinessLine project={project} />
      </MemoryRouter>
    </TransportProvider>
  </QueryClientProvider>
);

afterEach(cleanup);

// Medium tier (the Git tab line). Catches: a project that is not ready shown as ready, a missing
// item left out of the line, Read more that does not list every kind with its status, and a failed
// read shown as not set up instead of "can't tell" with a way to retry.
test('the line says ready, then names what a not-ready project is missing and expands every kind, and a failed read can be retried', async () => {
  const user = userEvent.setup({ delay: null });
  const ready = render(<Harness transport={hubAnswering([readyView])} />);
  const status = await screen.findByRole('status');
  expect(status.textContent).toContain(
    'Auto-merge ready. All 3 verification kinds covered or n/a on main.',
  );
  expect(within(status).getByText('Ask only for one-way doors')).toBeDefined();
  ready.unmount();

  render(<Harness transport={hubAnswering(['down', notReadyView])} />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Can’t tell if Orchard is set up for auto-merge.');
  expect(alert.textContent).toContain('The hub could not reach GitHub');
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));

  const line = await screen.findByText(/Not set up for auto-merge\./);
  expect(line.parentElement?.textContent).toContain(
    'Missing 2: kinds property-tests · feature map',
  );
  const readMore = screen.getByRole('button', { name: 'Read more' });
  expect(readMore.getAttribute('aria-expanded')).toBe('false');
  await user.click(readMore);
  expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe(
    'true',
  );

  const core = screen.getByRole('list', { name: 'Verification kinds · core' });
  const rows = within(core).getAllByRole('listitem');
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).toContain('Covered');
  expect(rows[0]?.textContent).toContain('by validate');
  expect(rows[1]?.textContent).toContain('“No IaC”');
  expect(rows[2]?.textContent).toContain('Missing');
  expect(rows[2]?.textContent).toContain('map it to a check');
  expect(
    screen.getByRole('link', { name: 'Open verification.json on GitHub ↗' }).getAttribute('href'),
  ).toBe('https://github.com/chief/thrively/blob/main/verification.json');
});

test('Medium: a waived kind read as covered or n/a is counted and shown as waived with Chief’s reason', async () => {
  const user = userEvent.setup({ delay: null });
  const waivedView: AutoMergeReadiness = {
    ...readyView,
    kinds: [
      covered('format'),
      {
        id: 'typecheck',
        group: 'core',
        catches: 'type errors',
        state: 'waived',
        reason: 'no Windows runner',
      },
    ],
  };
  render(<Harness transport={hubAnswering([waivedView])} />);
  const status = await screen.findByRole('status');
  expect(status.textContent).toContain(
    '1 of 2 verification kinds covered or n/a, 1 waived by Chief',
  );
  await user.click(screen.getByRole('button', { name: 'Read more' }));
  expect(screen.getByText('Waived')).toBeDefined();
  expect(screen.getByText(/waived by Chief: “no Windows runner”/u)).toBeDefined();
});
