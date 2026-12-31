import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { SecretEventView } from '@shared/validation/Secret';

import type { Project } from '../library/api/types';
import { accountView, modelToken, secretView } from '../secrets/testServer';
import { fakeProjectsServer, ProjectsHarness } from './testServer';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

afterEach(cleanup);

// the project (7) and the Work account (5) have different ids, so a request that swaps the two
// reads wrong
const storefront: Project = {
  id: 7,
  accountId: null,
  name: 'Storefront',
  description: '',
  githubUrl: null,
  workspacePath: '/workspaces/storefront',
  gitApprovals: { ...DEFAULT_GIT_APPROVALS },
  status: 'ready',
  failure: null,
  pinPosition: null,
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-01T09:00:00.000Z',
};

const imported = (id: number, projectId: number, envName: string): SecretEventView => ({
  id,
  secretId: id,
  kind: 'project',
  action: 'imported',
  name: envName,
  previousName: null,
  envName,
  projectId,
  at: '2026-10-20T09:00:00.000Z',
});

const railRow = (name: string): HTMLElement =>
  within(screen.getByRole('region', { name: 'Projects' })).getByRole('link', {
    name: new RegExp(name),
  });

// Bug: the account choice saves nothing (or the wrong id, a project id where the account's belongs,
// or not null to follow the default), an arrow key saves each option it passes over (a PUT and a
// change-log line per stop), the card and the rail keep the old account after the hub answered, the
// tab hides that a secret is due, or the section lists another project's secrets or change log.
// Tier: Medium (the project Credentials flow, through the real HTTP calls).
test('the Credentials section pins the project to an account and back to the default, and shows only its own secrets', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeProjectsServer({
    library: (library) => library.projects.push(storefront),
    secrets: {
      accounts: [
        accountView(1, 'Claude · Personal', { isDefault: true }),
        accountView(5, 'Claude · Work'),
      ],
      secrets: [
        secretView(31, {
          projectId: 7,
          envName: 'NPM_TOKEN',
          expiresInDays: 12,
          expiresAt: '2026-11-15T00:00:00Z',
        }),
        secretView(32, { projectId: 1, envName: 'HUB_ONLY_KEY' }),
      ],
      events: [imported(8, 7, 'NPM_TOKEN'), imported(7, 1, 'HUB_ONLY_KEY')],
    },
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const table = await screen.findByRole('table', { name: 'Storefront secrets' });
  expect(within(table).getByText('NPM_TOKEN')).toBeDefined();
  expect(within(table).queryByText('HUB_ONLY_KEY')).toBeNull();
  expect(screen.getByRole('tab', { name: /^Credentials/ }).textContent).toBe(
    'Credentials1 expiring',
  );
  const log = await screen.findByRole('list', { name: 'Recent changes in Storefront' });
  expect(
    within(log)
      .getAllByRole('listitem')
      .map((line) => line.textContent),
  ).toEqual([expect.stringContaining('You imported NPM_TOKEN into Storefront')]);

  const choice = screen.getByRole('radiogroup', { name: 'The Claude account Storefront runs on' });
  const followDefault = within(choice).getByRole('radio', { name: /Use the default/ });
  expect(followDefault.getAttribute('aria-checked')).toBe('true');
  expect(followDefault.textContent).toContain('Claude · Personal now');
  expect(railRow('Storefront').textContent).not.toContain('Claude · Work');
  const projectReads = server.sent('GET', '/projects').length;

  // the arrow keys walk the options without choosing any; Enter chooses the one focused
  followDefault.focus();
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(
    document.activeElement === within(choice).getByRole('radio', { name: /Claude · Work/ }),
  ).toBe(true);
  expect(server.sent('PUT', '/projects/7/account')).toEqual([]);
  expect(followDefault.getAttribute('aria-checked')).toBe('true');
  await user.keyboard('{Enter}');
  await waitFor(() =>
    expect(server.sent('PUT', '/projects/7/account')).toEqual([{ accountId: 5 }]),
  );
  const work = within(choice).getByRole('radio', { name: /Claude · Work/ });
  await waitFor(() => expect(work.getAttribute('aria-checked')).toBe('true'));
  expect(work.textContent).toContain('Pinned: stays on it even if the default changes.');
  expect(screen.getByText('Saved')).toBeDefined();
  expect(railRow('Storefront').textContent).toContain('Claude · Work');

  await user.click(followDefault);
  await waitFor(() => expect(followDefault.getAttribute('aria-checked')).toBe('true'));
  // choosing the card already chosen is no change: no third write
  await user.click(followDefault);
  expect(server.sent('PUT', '/projects/7/account')).toEqual([
    { accountId: 5 },
    { accountId: null },
  ]);
  expect(railRow('Storefront').textContent).not.toContain('Claude · Work');
  // the answers were swapped in: neither write read the projects again
  expect(server.sent('GET', '/projects')).toHaveLength(projectReads);
});

// Bug: the account choice shows no warning for an account whose token the last Test refused (only
// for one with no token), so the owner picks a default or a card whose next turn fails. Tier: Medium
// (the Credentials section's warnings on the account choice).
test('the account choice warns about a default or a card whose token was refused or is missing', async () => {
  const refused = (id: number, name: string): ReturnType<typeof accountView> =>
    accountView(id, name, { token: modelToken(900 + id, name, { testResult: 'refused' }) });
  const server = fakeProjectsServer({
    library: (library) => library.projects.push(storefront),
    secrets: {
      accounts: [
        { ...refused(1, 'Claude · Personal'), isDefault: true },
        refused(5, 'Claude · Lab'),
        accountView(6, 'Claude · Spare', { status: 'needsToken', token: null }),
      ],
    },
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const choice = await screen.findByRole('radiogroup', {
    name: 'The Claude account Storefront runs on',
  });
  expect(within(choice).getByRole('radio', { name: /Use the default/ }).textContent).toContain(
    'Claude · Personal’s last Test was refused: sessions that follow the default fail',
  );
  expect(within(choice).getByRole('radio', { name: /Claude · Lab/ }).textContent).toContain(
    'Its last Test was refused',
  );
  expect(within(choice).getByRole('radio', { name: /Claude · Spare/ }).textContent).toContain(
    'Has no token yet',
  );
});
