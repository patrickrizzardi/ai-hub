import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';
import type { Project } from '../library/api/types';
import { accountView } from '../secrets/testServer';
import type { AttachmentsSeed } from './attachmentsHub';
import { postgresAttachment } from './attachmentsHub';

afterEach(cleanup);

const storefront: Project = {
  id: 7,
  accountId: null,
  name: 'Storefront',
  description: '',
  githubUrl: null,
  workspacePath: '/workspaces/storefront',
  status: 'ready',
  failure: null,
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-01T09:00:00.000Z',
};

const credentials = (services: AttachmentsSeed): ReturnType<typeof fakeProjectsServer> =>
  fakeProjectsServer({
    library: (library) => library.projects.push(storefront),
    secrets: {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      services: { projects: { 7: storefront.name }, ...services },
    },
  });

const openEdit = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
): Promise<HTMLElement> => {
  await user.click(await screen.findByRole('button', { name: `Edit ${name}` }));
  return screen.findByRole('dialog', { name: `${name} in Storefront` });
};

const pressed = (button: HTMLElement): boolean => (button as HTMLButtonElement).disabled;

// Bug: Attach sends a name the preview refused (or none), the refusal shows nowhere near the name or
// is lost on the next try, a first attach whose start failed points at Settings (where the removed
// instance is gone) instead of showing its log lines, a refusal on a running instance hides the
// server's line or points at Settings, the password row shows or asks for a value, the attach
// re-reads the list instead of swapping the answer in, or the new attachment is missing from the
// Services group. Tier: Medium (the attach flow, through the real HTTP calls).
test('attach shows the preview, refuses a taken name at its field, shows a failed start with its lines and a refusal with its detail, then adds the row', async () => {
  const user = userEvent.setup({ delay: null });
  const server = credentials({ taken: ['taken_shop'] });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  expect(await screen.findByText(/No services yet/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Attach' }));
  const dialog = await screen.findByRole('dialog', { name: 'Attach a service to Storefront' });
  const table = await within(dialog).findByRole('table', { name: 'Environment variables' });
  expect(within(dialog).getByLabelText<HTMLInputElement>('Database 1').value).toBe('storefront');
  expect(within(table).getByLabelText<HTMLInputElement>('URL variable').value).toBe('DATABASE_URL');
  expect(
    within(table).getByText('postgresql://hub_p7:••••@127.0.0.1:5432/storefront'),
  ).toBeDefined();
  // the password has a variable name to change and a sealed row, never a value to read or type
  const password = within(table).getByRole('row', { name: /Password/ });
  expect(within(password).getByText('Made by the hub')).toBeDefined();
  expect(within(password).getByText('Sealed')).toBeDefined();
  expect(within(password).getAllByRole('textbox')).toHaveLength(1);

  fireEvent.change(within(dialog).getByLabelText('Database 1'), {
    target: { value: 'taken_shop' },
  });
  expect(
    await within(dialog).findByText(/"taken_shop" is in use by another project/),
  ).toBeDefined();
  const attach = within(dialog).getByRole('button', { name: /^Attach Postgres/ });
  expect(pressed(attach)).toBe(true);

  fireEvent.change(within(dialog).getByLabelText('Database 1'), { target: { value: 'shop' } });
  await waitFor(() => expect(pressed(attach)).toBe(false));
  // a first attach whose instance fails to start: the hub removes the instance, so its last lines
  // are only in the answer, and a pointer to Settings would lead nowhere
  server.failNext('POST', '/projects/7/service-attachments', 409, {
    error: 'Postgres 17 did not start.',
    code: 'startFailed',
    reasons: ['FATAL: could not map anonymous shared memory', 'LOG: database system is shut down'],
  });
  await user.click(attach);
  const started = await within(dialog).findByRole('alert');
  expect(started.textContent).toContain('Postgres 17 did not start.');
  expect(within(started).getByText(/FATAL: could not map anonymous shared memory/)).toBeDefined();
  expect(within(dialog).queryByRole('link', { name: 'Settings › Services' })).toBeNull();

  // a refusal on a running instance: the plain cause first, the server's own line under it, and no
  // pointer to Settings, which has nothing more to show
  server.failNext('POST', '/projects/7/service-attachments', 409, {
    error: 'Postgres refused the user for Storefront, so nothing was kept.',
    code: 'provisionFailed',
    detail: 'ERROR: permission denied to create role',
    issues: [],
  });
  await user.click(within(dialog).getByRole('button', { name: /^Attach Postgres/ }));
  const refusal = await within(dialog).findByText(/Postgres refused the user for Storefront/);
  expect(refusal.textContent).toBe(
    'Postgres refused the user for Storefront, so nothing was kept.',
  );
  expect(within(dialog).getByText('ERROR: permission denied to create role')).toBeDefined();
  expect(within(dialog).queryByRole('link', { name: 'Settings › Services' })).toBeNull();

  await user.click(within(dialog).getByRole('button', { name: /^Attach Postgres/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('POST', '/projects/7/service-attachments')).toEqual([
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
  ]);
  const group = within(await screen.findByRole('list', { name: 'Storefront services' }));
  expect(group.getByRole('listitem', { name: 'Postgres 17' }).textContent).toContain('shop');
  // the answer was swapped in: the list was read once, on load
  expect(server.sent('GET', '/service-attachments')).toHaveLength(1);
});

const withTestDatabase = (): ReturnType<typeof credentials> =>
  credentials({
    attachments: [
      postgresAttachment({
        id: 11,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['storefront', 'storefront_test'],
        extras: [['TEST_DATABASE_URL', 'url', 'storefront_test', 'Test database']],
      }),
    ],
  });

// Bug: the edit lets the first database go (the default variables carry it), lets another go while
// a variable still carries it (the hub refuses it after the owner waited), or keeps blocking it
// after the variable is removed in the same edit. Tier: Medium (the edit flow, through the real HTTP
// calls).
test('edit keeps the first database, and blocks dropping one a variable carries until that variable is removed too', async () => {
  const user = userEvent.setup({ delay: null });
  const server = withTestDatabase();
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const secrets = await screen.findByRole('table', { name: 'Storefront secrets' });
  expect(within(secrets).getByRole('row', { name: /TEST_DATABASE_URL/ }).textContent).toContain(
    'from Postgres 17 · URL',
  );
  // the attachment's own variables belong to the attachment, not to this list
  expect(within(secrets).queryByText('DB_HOST')).toBeNull();

  const dialog = await openEdit(user, 'Postgres 17');
  // the first database is the one the default variables carry: nothing can remove it
  expect(
    within(dialog).getByRole('button', { name: 'Remove storefront, unavailable' }),
  ).toBeDefined();
  expect(within(dialog).queryByRole('button', { name: 'Remove storefront' })).toBeNull();
  const save = within(dialog).getByRole('button', { name: 'Save' });
  expect(pressed(save)).toBe(true);

  await user.click(within(dialog).getByRole('button', { name: 'Remove storefront_test' }));
  expect(
    within(dialog).getByText(
      'TEST_DATABASE_URL still carries storefront_test. Point it at another database or remove it here first.',
    ),
  ).toBeDefined();
  expect(pressed(save)).toBe(true);

  await user.click(
    within(dialog).getByRole('button', { name: 'Remove variable TEST_DATABASE_URL' }),
  );
  expect(within(dialog).queryByText(/still carries/)).toBeNull();
  fireEvent.change(within(dialog).getByLabelText('Host variable'), {
    target: { value: 'DB_HOSTNAME' },
  });
  await user.click(within(dialog).getByRole('button', { name: 'Add a database' }));
  fireEvent.change(within(dialog).getByLabelText('New database 1'), {
    target: { value: 'storefront_e2e' },
  });
  expect(pressed(save)).toBe(false);
  expect(pressed(save)).toBe(false);
});

// Bug: the edit sends something other than what the owner changed, drops a database with no confirm
// that names it, loses the draft when the hub refuses, hides the databases the hub dropped, or
// leaves the Credentials list showing a variable or database the edit removed. Tier: Medium (the
// edit flow, through the real HTTP calls).
test('edit confirms a drop, keeps the draft when the hub refuses, and shows what was dropped and the list it left', async () => {
  const user = userEvent.setup({ delay: null });
  const server = withTestDatabase();
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const dialog = await openEdit(user, 'Postgres 17');
  const reads = server.sent('GET', '/service-attachments').length;
  await user.click(within(dialog).getByRole('button', { name: 'Remove storefront_test' }));
  await user.click(
    within(dialog).getByRole('button', { name: 'Remove variable TEST_DATABASE_URL' }),
  );
  fireEvent.change(within(dialog).getByLabelText('Host variable'), {
    target: { value: 'DB_HOSTNAME' },
  });
  await user.click(within(dialog).getByRole('button', { name: 'Add a database' }));
  fireEvent.change(within(dialog).getByLabelText('New database 1'), {
    target: { value: 'storefront_e2e' },
  });
  const save = within(dialog).getByRole('button', { name: 'Save' });

  // the hub knows something the view did not (a variable another tab just pointed at it)
  const carried =
    'TEST_DATABASE_URL still carries "storefront_test"; point it at another database or remove it first';
  server.failNext('PATCH', '/service-attachments/11', 409, {
    error: carried,
    code: 'databaseCarried',
    issues: [{ path: 'removeDatabases.0', message: carried }],
  });
  await user.click(save);
  expect(within(dialog).getByText(/Saving drops storefront_test on Postgres 17/)).toBeDefined();
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test and save' }));
  expect(await within(dialog).findByText(carried)).toBeDefined();
  expect(server.attachments()[0]?.databases).toEqual(['storefront', 'storefront_test']);

  // the refusal changed nothing the owner entered: the same edit goes again, and the hub takes it
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test and save' }));
  expect(
    await within(dialog).findByText(
      /Dropped storefront_test and storefront_test_ci on Postgres 17/,
    ),
  ).toBeDefined();
  const sent = server.sent('PATCH', '/service-attachments/11');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[1]).toEqual({
    rename: [{ id: 1100, envName: 'DB_HOSTNAME' }],
    remove: [1110],
    addDatabases: ['storefront_e2e'],
    removeDatabases: ['storefront_test'],
  });
  expect(within(dialog).getByLabelText<HTMLInputElement>('Database 2').value).toBe(
    'storefront_e2e',
  );
  expect(within(dialog).getByLabelText<HTMLInputElement>('Host variable').value).toBe(
    'DB_HOSTNAME',
  );

  await user.click(within(dialog).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const row = screen.getByRole('listitem', { name: 'Postgres 17' });
  expect(row.textContent).toContain('storefront_e2e');
  expect(row.textContent).not.toContain('storefront_test');
  expect(screen.queryByText('TEST_DATABASE_URL')).toBeNull();
  // the saved answer was swapped in: nothing read the list again after it
  expect(server.sent('GET', '/service-attachments')).toHaveLength(reads);
});

// Bug: Remove is pressable while a session holds the instance (the hub refuses after the owner
// confirmed), says nothing of who holds it, removes without listing the databases it drops, or a
// failed attachment shows no reason or next step. Tier: Medium (the remove flow, through the real
// HTTP calls).
test('remove is blocked with the sessions named, confirms with the databases, and a failed attachment says why', async () => {
  const user = userEvent.setup({ delay: null });
  const server = credentials({
    attachments: [
      postgresAttachment({
        id: 11,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['storefront'],
        sessions: ['Storefront lead', 'Checkout fixer'],
      }),
      postgresAttachment({
        id: 12,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['legacy', 'legacy_test'],
        version: '16',
        failure: 'Postgres refused the user: role "hub_p7" cannot be created.',
      }),
    ],
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const blocked = await openEdit(user, 'Postgres 17');
  const remove = within(blocked).getByRole('button', { name: 'Remove Postgres 17, unavailable' });
  expect(remove.getAttribute('aria-description')).toBe(
    '2 Storefront sessions are using it: Storefront lead and Checkout fixer. Remove it when they end.',
  );
  // the reason is on screen too, not only in the blocked button's description (a phone has no hover)
  expect(
    within(blocked).getByText(
      'Remove is blocked. 2 Storefront sessions are using it: Storefront lead and Checkout fixer. Remove it when they end.',
    ),
  ).toBeDefined();
  await user.click(remove);
  expect(server.sent('DELETE', '/service-attachments/11')).toEqual([]);
  await user.click(within(blocked).getByRole('button', { name: 'Cancel' }));

  const failed = await openEdit(user, 'Postgres 16');
  expect(
    within(failed).getByText(/Its user or databases could not be made on Postgres 16:/)
      .parentElement?.textContent,
  ).toContain(
    'The next Storefront session start tries to make it again, and sessions fail to start until that works. Removing the attachment drops its databases and their data',
  );
  await user.click(within(failed).getByRole('button', { name: 'Remove' }));
  expect(within(failed).getByText(/It drops the databases/).textContent).toContain(
    'legacy, legacy_test',
  );
  await user.click(within(failed).getByRole('button', { name: 'Keep it' }));
  expect(within(failed).queryByText(/It drops the databases/)).toBeNull();
  await user.click(within(failed).getByRole('button', { name: 'Remove' }));
  await user.click(within(failed).getByRole('button', { name: 'Remove Postgres 16' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('DELETE', '/service-attachments/12')).toHaveLength(1);
  expect(screen.queryByRole('listitem', { name: 'Postgres 16' })).toBeNull();
  expect(screen.getByRole('listitem', { name: 'Postgres 17' })).toBeDefined();
});

// Bug: a password-looking value in a field the contract does not have (a hub that starts sending it,
// or a client change that spreads a whole row into the page) reaches the screen: in text, a
// tooltip's description, an attribute or an input's value, in any state of the attach, edit or
// secret dialogs. Tier: High (a service password is sealed and must never be shown).
test('a password in a field no screen reads is on none of them, in any state of the attach, edit or secret flow', async () => {
  const leak = 'hunter2-S3cr3tPw';
  const user = userEvent.setup({ delay: null });
  const server = credentials({
    leak,
    attachments: [
      postgresAttachment({
        id: 11,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['storefront'],
        sessions: ['Storefront lead'],
        failure: 'Postgres refused the user.',
        extras: [['TEST_DATABASE_URL', 'url', 'storefront', 'Test database']],
      }),
    ],
  });
  const expectNoLeak = (): void => {
    const inputs = [...document.querySelectorAll('input, textarea')].map(
      (field) => (field as HTMLInputElement).value,
    );
    expect(document.body.innerHTML).not.toContain(leak);
    expect(document.body.textContent).not.toContain(leak);
    expect(inputs.join('\n')).not.toContain(leak);
  };
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  await screen.findByRole('listitem', { name: 'Postgres 17' });
  expectNoLeak();

  const edit = await openEdit(user, 'Postgres 17');
  expectNoLeak();
  await user.click(within(edit).getByRole('button', { name: 'Add a database' }));
  fireEvent.change(within(edit).getByLabelText('New database 1'), {
    target: { value: 'extra_db' },
  });
  await user.click(within(edit).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expectNoLeak();

  await user.click(screen.getByRole('button', { name: 'Attach' }));
  const attach = await screen.findByRole('dialog', { name: 'Attach a service to Storefront' });
  await within(attach).findByRole('table', { name: 'Environment variables' });
  expectNoLeak();
  await user.click(within(attach).getByRole('button', { name: 'Cancel' }));

  await user.click(screen.getByRole('button', { name: 'Add secret' }));
  const add = await screen.findByRole('dialog', { name: 'Add a project secret' });
  await user.click(within(add).getByRole('radio', { name: 'From a service' }));
  await user.click(within(add).getByRole('combobox', { name: 'Which value' }));
  await user.click(await screen.findByRole('option', { name: 'Password' }));
  expect(within(add).getByText('Sealed')).toBeDefined();
  expectNoLeak();
});
