import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { accountView, fakeSecretsServer, SecretsHarness, secretView } from './testServer';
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

const pasted = [
  '# storefront/.env.local',
  'NPM_TOKEN=npm_example',
  'STRIPE_TEST_KEY=sk_test_example',
  'LOG_LEVEL=debug',
  'SENTRY_DSN=',
  'PORT=4000',
  'PATH=/usr/bin',
].join('\n');

const statusOf = (table: HTMLElement, envName: string): string | null =>
  within(table).getByText(envName).closest('[role="row"]')?.textContent ?? null;

// Bug: the preview marks a variable the project holds as new (so the hub rejects the create), ticks
// an empty, reserved or port-like one, sends rows that were left unticked or a new row without the
// name typed for it, or hides which items the hub rejected and why. Tier: Medium (the import flow,
// parse to per-item results).
test('an import sorts each variable, sends only the ticked ones with their names, and shows what the hub did with each', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [
        secretView(31, { projectId: 2, envName: 'NPM_TOKEN', name: 'Package registry token' }),
      ],
      importRefusals: { LOG_LEVEL: 'The hub refused it for this test' },
    },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a secret to Storefront' }));
  await user.click(screen.getByRole('button', { name: 'Import a .env instead' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import a .env file' });
  fireEvent.change(within(dialog).getByLabelText('The file'), { target: { value: pasted } });

  expect(within(dialog).getByRole('heading', { name: '6 variables found' })).toBeDefined();
  const table = within(dialog).getByRole('table', { name: 'Variables in the file' });
  expect(statusOf(table, 'NPM_TOKEN')).toContain('Replaces existing');
  expect(statusOf(table, 'STRIPE_TEST_KEY')).toContain('New');
  expect(statusOf(table, 'SENTRY_DSN')).toContain('Skipped · empty');
  expect(statusOf(table, 'PORT')).toContain('Left unticked: it looks like a port');
  expect(statusOf(table, 'PATH')).toContain('Skipped · hub name');
  const box = (name: string): HTMLElement => within(table).getByRole('checkbox', { name });
  expect(box('Import PORT').getAttribute('aria-checked')).toBe('false');
  expect(box('SENTRY_DSN cannot be imported').hasAttribute('disabled')).toBe(true);
  expect(box('Import all that can be imported').getAttribute('aria-checked')).toBe('mixed');

  fireEvent.change(within(table).getByLabelText('Friendly name for STRIPE_TEST_KEY'), {
    target: { value: 'Stripe sandbox' },
  });
  await user.click(box('Import all that can be imported'));
  expect(box('Import PORT').getAttribute('aria-checked')).toBe('true');
  await user.click(box('Import PORT'));
  expect(
    within(dialog).getByText(/3 of 4 ticked · 1 will replace values already saved/),
  ).toBeDefined();
  await user.click(within(dialog).getByRole('button', { name: 'Import 3 secrets' }));

  const results = await within(dialog).findByRole('table', { name: 'What the import did' });
  expect(server.sent('POST', '/secrets/import')).toEqual([
    {
      projectId: 2,
      items: [
        { envName: 'NPM_TOKEN', value: 'npm_example', policy: 'replace' },
        {
          envName: 'STRIPE_TEST_KEY',
          value: 'sk_test_example',
          policy: 'create',
          name: 'Stripe sandbox',
          plain: false,
        },
        { envName: 'LOG_LEVEL', value: 'debug', policy: 'create', name: 'Log level', plain: false },
      ],
    },
  ]);
  expect(statusOf(results, 'NPM_TOKEN')).toContain('Replaced');
  expect(statusOf(results, 'STRIPE_TEST_KEY')).toContain('Created');
  expect(statusOf(results, 'LOG_LEVEL')).toContain('The hub refused it for this test');
  expect(
    within(results)
      .getAllByRole('columnheader')
      .map((header) => header.textContent),
  ).toEqual(['Variable', 'Result', 'Detail']);

  await user.click(within(dialog).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText('Stripe sandbox')).toBeDefined();
  // the Import dialog replaced the Add dialog the row's button opened: focus goes back to that button
  await waitFor(() =>
    expect(
      document.activeElement === screen.getByRole('button', { name: 'Add a secret to Storefront' }),
    ).toBe(true),
  );
});

// Bug: a partial refusal wipes the pasted text and the ticks so the rejected rows cannot be
// retried, the retry sends the saved rows again, or nothing a screen reader can hear says the answer
// arrived. Tier: Medium (the import's partial-refusal state, which a caller handles differently).
test('a refused row stays ticked with the text for a retry that sends only it, and the answer is announced', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [secretView(31, { projectId: 2, envName: 'NPM_TOKEN' })],
      importRefusals: { LOG_LEVEL: 'The hub refused it for this test' },
    },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a secret to Storefront' }));
  await user.click(screen.getByRole('button', { name: 'Import a .env instead' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import a .env file' });
  const text = 'LOG_LEVEL=debug\nREGION=eu';
  fireEvent.change(within(dialog).getByLabelText('The file'), { target: { value: text } });
  await user.click(within(dialog).getByRole('button', { name: 'Import 2 secrets' }));

  // the answer is announced and its heading takes focus
  await within(dialog).findByRole('table', { name: 'What the import did' });
  expect(within(dialog).getByText('1 saved, 1 rejected').getAttribute('role')).toBe('status');
  expect(
    document.activeElement ===
      within(dialog).getByRole('heading', { name: '1 secret saved in Storefront · 1 rejected' }),
  ).toBe(true);
  // the text stays, and only the refused row stays ticked
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>('The file').value).toBe(text);
  const preview = within(dialog).getByRole('table', { name: 'Variables in the file' });
  const boxes = within(preview).getAllByRole('checkbox', { name: /^Import [A-Z_]+$/ });
  expect(
    boxes
      .filter((held) => held.getAttribute('aria-checked') === 'true')
      .map((held) => held.getAttribute('aria-label')),
  ).toEqual(['Import LOG_LEVEL']);
  await user.click(within(dialog).getByRole('button', { name: 'Import 1 secret' }));
  await waitFor(() => expect(server.sent('POST', '/secrets/import')).toHaveLength(2));
  expect(server.sent('POST', '/secrets/import')[1]).toEqual({
    projectId: 2,
    items: [
      { envName: 'LOG_LEVEL', value: 'debug', policy: 'create', name: 'Log level', plain: false },
    ],
  });
});

// Bug: a body the hub refuses shows nowhere (the dim count line swallowed it) or the pasted text is
// lost with it. Tier: Medium (the import's refusal, which a caller handles differently).
test('an import the hub refuses shows why as an alert and keeps the text', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    { accounts: [accountView(1, 'Claude · Personal', { isDefault: true })] },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  const [opener] = await screen.findAllByRole('button', { name: 'Import .env' });
  if (opener === undefined) {
    throw new Error('The page has no Import .env button');
  }
  await user.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Import a .env file' });
  fireEvent.change(within(dialog).getByLabelText('The file'), { target: { value: 'ONE=1' } });
  server.failNext('POST', '/secrets/import', 400, {
    error: 'The import was refused',
    issues: [{ path: 'items.0.value', message: 'The value is not allowed here' }],
  });
  await user.click(within(dialog).getByRole('button', { name: 'Import 1 secret' }));
  const alert = await within(dialog).findByRole('alert');
  expect(alert.textContent).toContain('The import was refused');
  expect(alert.textContent).toContain('The value is not allowed here');
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>('The file').value).toBe('ONE=1');
});

// Bug: every row of an import goes out with one shared kind (or one guessed from its name or
// value), so marking REGION plain makes LOG_LEVEL plain too or leaves REGION a secret; or an
// untouched replace row sends plain: false and quietly turns a stored plain variable back into a
// secret. Tier: Medium (the import's per-row kind, which decides what agents' output hides).
test('an import with one row marked Plain sends plain for that row only, and an untouched replace row sends none', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [secretView(31, { projectId: 2, envName: 'DB_NAME', plain: true, value: 'shop' })],
    },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a secret to Storefront' }));
  await user.click(screen.getByRole('button', { name: 'Import a .env instead' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import a .env file' });
  fireEvent.change(within(dialog).getByLabelText('The file'), {
    target: { value: 'REGION=eu\nAPI_KEY=abc\nDB_NAME=shop2' },
  });

  // nothing is guessed: every new row starts as a secret, and a replace row shows what is saved
  const kind = (envName: string, choice: 'Secret' | 'Plain'): HTMLElement =>
    within(within(dialog).getByRole('radiogroup', { name: `Kind of ${envName}` })).getByRole(
      'radio',
      { name: choice },
    );
  expect(kind('REGION', 'Secret').getAttribute('aria-checked')).toBe('true');
  expect(kind('API_KEY', 'Secret').getAttribute('aria-checked')).toBe('true');
  expect(kind('DB_NAME', 'Plain').getAttribute('aria-checked')).toBe('true');

  await user.click(kind('REGION', 'Plain'));
  await user.click(within(dialog).getByRole('button', { name: 'Import 3 secrets' }));
  await within(dialog).findByRole('table', { name: 'What the import did' });

  expect(server.sent('POST', '/secrets/import')).toEqual([
    {
      projectId: 2,
      items: [
        { envName: 'REGION', value: 'eu', policy: 'create', name: 'Region', plain: true },
        { envName: 'API_KEY', value: 'abc', policy: 'create', name: 'Api key', plain: false },
        { envName: 'DB_NAME', value: 'shop2', policy: 'replace' },
      ],
    },
  ]);
});
