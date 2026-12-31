import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { postgresAttachment } from '../services/attachmentsHub';
import { accountView, fakeSecretsServer, secretView, SecretsHarness } from './testServer';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

afterEach(cleanup);

const storefront: Project = {
  id: 2,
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

const rowOf = (name: string): HTMLElement =>
  screen.getByRole('row', { name: new RegExp(`\\b${name}\\b`) });

const storefrontHub = (): ReturnType<typeof fakeSecretsServer> =>
  fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [secretView(31, { projectId: 2, envName: 'SENTRY_DSN', name: 'Sentry DSN' })],
      services: {
        projects: { 2: 'Storefront' },
        attachments: [
          postgresAttachment({
            id: 11,
            projectId: 2,
            projectName: 'Storefront',
            databases: ['storefront', 'storefront_test'],
            extras: [['TEST_DATABASE_URL', 'url', 'storefront_test', 'Test database']],
          }),
        ],
      },
    },
    (library) => library.projects.push(storefront),
  );

// Bug: a variable that follows a service is missing from the project's list, is listed with the
// attachment's own six variables, or looks like a typed secret (Replace, an expiry, a value to
// type). Tier: Medium (the Secrets page's service variable list, through the real HTTP calls).
test("a variable from a service is listed read-only with its source, ahead of the typed ones, without the attachment's own variables", async () => {
  const server = storefrontHub();
  render(<SecretsHarness transport={server.transport} />);

  await screen.findByRole('table', { name: 'Project secrets' });
  expect(
    screen.getByText(/Database and cache connections, and their sealed passwords/),
  ).toBeDefined();
  // the service variable leads its project's rows, tagged with its source, with Edit and no expiry
  await screen.findByText('TEST_DATABASE_URL');
  const service = rowOf('TEST_DATABASE_URL');
  expect(service.textContent).toContain('Test database');
  expect(service.textContent).toContain('from Postgres 17 · URL');
  expect(within(service).queryByRole('button', { name: /^Replace/ })).toBeNull();
  expect(within(service).getByRole('button', { name: 'Edit TEST_DATABASE_URL' })).toBeDefined();
  expect(rowOf('SENTRY_DSN').textContent).not.toContain('from Postgres');
  // the attachment's own variables are shown on its project's Credentials tab, not here
  expect(screen.queryByText('DB_HOST')).toBeNull();
  expect(screen.getByRole('rowgroup', { name: /Storefront/ }).textContent).toContain(
    '2 variables · 1 service',
  );
});

const openFromService = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await screen.findByText('TEST_DATABASE_URL');
  await user.click(screen.getByRole('button', { name: 'Add a secret to Storefront' }));
  const add = await screen.findByRole('dialog', { name: 'Add a project secret' });
  fireEvent.change(within(add).getByLabelText('Friendly name'), {
    target: { value: 'E2E database' },
  });
  await user.click(within(add).getByRole('radio', { name: 'From a service' }));
  return add;
};

// Bug: the dialog's "From a service" previews another database than the one picked, or shows a
// password's value. Tier: Medium (the secret dialog's service pick, through the real HTTP calls).
test('a value from a service is picked and previewed, and a password is never shown', async () => {
  const user = userEvent.setup({ delay: null });
  const server = storefrontHub();
  render(<SecretsHarness transport={server.transport} />);
  const add = await openFromService(user);
  expect(within(add).queryByLabelText('Value')).toBeNull();
  expect(within(add).getByRole('combobox', { name: 'Attachment' }).textContent).toContain(
    'Postgres 17',
  );
  const reads = (): string | null =>
    within(add).getByLabelText('In a session it reads').textContent;
  expect(reads()).toBe('postgresql://hub_p2:••••@127.0.0.1:5432/storefront');

  await user.click(within(add).getByRole('combobox', { name: 'Of database' }));
  await user.click(await screen.findByRole('option', { name: 'storefront_test' }));
  expect(reads()).toBe('postgresql://hub_p2:••••@127.0.0.1:5432/storefront_test');

  await user.click(within(add).getByRole('combobox', { name: 'Which value' }));
  await user.click(await screen.findByRole('option', { name: 'Password' }));
  expect(reads()).toContain('Made by the hub');
  expect(within(add).queryByRole('combobox', { name: 'Of database' })).toBeNull();
});

// Bug: the dialog's "From a service" sends something other than the attachment, value and database
// picked (a typed secret with no value; the attachment's first database for a variable the owner
// pointed at its test database, so the agent's suite runs against the main one; a pick lost when the
// value goes to Password and back), refuses a name the attachment already has with no message at the
// name, or leaves the new variable out of the list until a reload, or its Edit opens the
// typed-secret editor, or opens the attachment somewhere other than the variable clicked. Tier:
// Medium (the secret dialog's service save, through the real HTTP calls).
test('a value from a service is saved to its attachment, listed with its source, and its Edit opens on it', async () => {
  const user = userEvent.setup({ delay: null });
  const server = storefrontHub();
  render(<SecretsHarness transport={server.transport} />);
  const add = await openFromService(user);
  await user.click(within(add).getByRole('combobox', { name: 'Of database' }));
  await user.click(await screen.findByRole('option', { name: 'storefront_test' }));
  await user.click(within(add).getByRole('combobox', { name: 'Which value' }));
  await user.click(await screen.findByRole('option', { name: 'Password' }));
  await user.click(within(add).getByRole('combobox', { name: 'Which value' }));
  await user.click(await screen.findByRole('option', { name: 'URL' }));
  expect(within(add).getByLabelText('In a session it reads').textContent).toBe(
    'postgresql://hub_p2:••••@127.0.0.1:5432/storefront_test',
  );

  fireEvent.change(within(add).getByLabelText('Environment variable'), {
    target: { value: 'TEST_DATABASE_URL' },
  });
  await user.click(within(add).getByRole('button', { name: 'Add variable' }));
  expect(
    await within(add).findByText(/TEST_DATABASE_URL is already one of this attachment/),
  ).toBeDefined();

  fireEvent.change(within(add).getByLabelText('Environment variable'), {
    target: { value: 'E2E_DATABASE_URL' },
  });
  await user.click(within(add).getByRole('button', { name: 'Add variable' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('POST', '/secrets')).toEqual([]);
  expect(server.sent('PATCH', '/service-attachments/11').at(-1)).toEqual({
    add: [
      {
        envName: 'E2E_DATABASE_URL',
        carries: 'url',
        database: 'storefront_test',
        label: 'E2E database',
      },
    ],
  });
  expect(rowOf('E2E_DATABASE_URL').textContent).toContain('from Postgres 17 · URL');

  // Edit opens the attachment that gives it, not a typed secret's editor
  await user.click(
    within(rowOf('E2E_DATABASE_URL')).getByRole('button', { name: 'Edit E2E_DATABASE_URL' }),
  );
  const edit = await screen.findByRole('dialog', { name: 'Postgres 17 in Storefront' });
  expect(document.activeElement).toBe(within(edit).getByLabelText('URL variable E2E_DATABASE_URL'));
});
