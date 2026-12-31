import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';
import type { Project } from '../library/api/types';
import { accountView } from '../secrets/testServer';
import type { AttachmentsSeed } from './attachmentsHub';
import { postgresAttachment } from './attachmentsHub';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';

afterEach(cleanup);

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

// Bug: Attach sends a name the preview refused (or none), leaves a switched-off service out of the
// picker with no reason (or lets it be picked), the refusal shows nowhere near the name or is lost
// on the next try, a first attach whose start failed points at Settings (where the removed instance
// is gone) instead of showing its log lines or, with none, saying nothing was attached, a refusal on a running instance hides the
// server's line or points at Settings, a password row (the project's or the admin's) shows or asks for a value, the attach
// re-reads the list instead of swapping the answer in, or the new attachment is missing from the
// Services group. Tier: Medium (the attach flow, through the real HTTP calls).
test('attach shows the preview, refuses an invalid name at its field, shows a failed start with its lines and a refusal with its detail, then adds the row', async () => {
  const user = userEvent.setup({ delay: null });
  const server = credentials({ invalid: ['Bad-Shop'], dragonflyOff: true });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  expect(await screen.findByText(/No services yet/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Attach' }));
  const dialog = await screen.findByRole('dialog', { name: 'Attach a service to Storefront' });
  const table = await within(dialog).findByRole('table', { name: 'Environment variables' });
  // a switched-off service is shown, dimmed and not choosable, with why and where to switch it on
  expect([
    within(dialog).getByRole('radio', { name: 'Dragonfly' }).hasAttribute('disabled'),
    within(dialog).getByText(/is turned off in/).textContent,
  ]).toEqual([true, 'Dragonfly is turned off in Settings › Services.']);
  expect(within(dialog).getByLabelText<HTMLInputElement>('Database 1').value).toBe('storefront');
  expect(within(table).getByLabelText<HTMLInputElement>('URL variable').value).toBe('DATABASE_URL');
  expect(
    within(table).getByText('postgresql://hub_p7:••••@127.0.0.1:5432/storefront'),
  ).toBeDefined();
  // each password (the project's, the instance's admin) has a variable name to change and a sealed
  // row, never a value to read or type; the admin user reads its name
  const passwords = ['Password', 'Admin password'].map((name) =>
    within(table).getByRole('row', { name: new RegExp(`^${name}`) }),
  );
  expect([
    passwords.map((row) => [
      within(row).queryByText('Made by the hub') !== null,
      within(row).queryByText('Sealed') !== null,
      within(row).getAllByRole('textbox').length,
    ]),
    within(table).getByLabelText<HTMLInputElement>('Admin user variable').value,
    within(table).queryByText('postgres') !== null,
  ]).toEqual([
    [
      [true, true, 1],
      [true, true, 1],
    ],
    'DB_ADMIN_USER',
    true,
  ]);

  fireEvent.change(within(dialog).getByLabelText('Database 1'), {
    target: { value: 'Bad-Shop' },
  });
  const invalid = await within(dialog).findByText(/"Bad-Shop" is not a name Postgres accepts/);
  // the message is the input's description, so a screen reader hears it at the field
  expect(within(dialog).getByLabelText('Database 1').getAttribute('aria-describedby')).toBe(
    invalid.id,
  );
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
    instanceKept: false,
  });
  await user.click(attach);
  const started = await within(dialog).findByRole('alert');
  expect([
    started.textContent.includes('Postgres 17 did not start.'),
    within(started).queryByText(/FATAL: could not map anonymous shared memory/) === null,
    started.querySelector('a'),
  ]).toEqual([true, false, null]);
  // the same with no lines from the container: still no pointer to the removed instance
  server.failNext('POST', '/projects/7/service-attachments', 409, {
    error: 'Postgres 17 did not start before its deadline. Nothing was attached.',
    code: 'startFailed',
    reasons: [],
    instanceKept: false,
  });
  await user.click(within(dialog).getByRole('button', { name: /^Attach Postgres/ }));
  const bare = await within(dialog).findByText(/did not start before its deadline/);
  expect([bare.textContent, bare.querySelector('a')]).toEqual([
    'Postgres 17 did not start before its deadline. Nothing was attached.',
    null,
  ]);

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
  expect([
    refusal.textContent,
    within(dialog).queryByText('ERROR: permission denied to create role') === null,
    refusal.closest('[role="alert"]')?.querySelector('a'),
  ]).toEqual(['Postgres refused the user for Storefront, so nothing was kept.', false, null]);

  await user.click(within(dialog).getByRole('button', { name: /^Attach Postgres/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('POST', '/projects/7/service-attachments')).toEqual([
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
    { service: 'postgres', databases: ['shop'], scope: 'project', env: {} },
  ]);
  const group = within(await screen.findByRole('list', { name: 'Storefront services' }));
  expect(group.getByRole('listitem', { name: 'Postgres 17' }).textContent).toContain('shop');
  // the answer was swapped in: the list was read once, on load
  expect(server.sent('GET', '/service-attachments')).toHaveLength(1);
});

// Bug: a second Postgres in a project is refused on all eight default names with nothing suggested
// (both versions default to DB_HOST and the rest), the dialog fires an alert per name that the
// suggestion makes false a moment later, the rewrite is not announced, the suggested names are
// not what is sent, or a
// preview that fails takes the Databases field and the table with it so the name that caused it
// cannot be fixed. Tier: Medium (the attach dialog's preview, through the real HTTP calls).
test('attach suggests names under the service when the defaults are taken, and keeps its fields when the preview fails', async () => {
  const user = userEvent.setup({ delay: null });
  const server = credentials({
    attachments: [
      postgresAttachment({
        id: 11,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['storefront'],
        version: '16',
      }),
    ],
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);
  // every alert the dialog raises on its way to the suggestion
  const alerts: Array<string> = [];
  const watch = new MutationObserver(() => {
    for (const alert of document.querySelectorAll('[role="alert"]')) {
      alerts.push(alert.textContent);
    }
  });
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  await user.click(await screen.findByRole('button', { name: 'Attach' }));
  const dialog = await screen.findByRole('dialog', { name: 'Attach a service to Storefront' });
  await waitFor(() =>
    expect(within(dialog).getByLabelText<HTMLInputElement>('Host variable').value).toBe(
      'POSTGRES_HOST',
    ),
  );
  watch.disconnect();
  expect(alerts).toEqual([]);
  expect(within(dialog).getByLabelText<HTMLInputElement>('URL variable').value).toBe(
    'POSTGRES_DATABASE_URL',
  );
  // said once, in a polite region that was there before the line arrived
  const rewritten = within(dialog).getByText(/so these start with/);
  expect([rewritten.textContent, rewritten.closest('[role="status"]') === null]).toEqual([
    'The default names are already used in Storefront, so these start with POSTGRES_. They are yours to change.',
    false,
  ]);

  server.failNext('POST', '/projects/7/service-attachments/preview', 400, {
    error: 'Invalid input',
    issues: [{ path: 'databases.0', message: 'Too long' }],
  });
  fireEvent.change(within(dialog).getByLabelText('Database 1'), {
    target: { value: 'x'.repeat(65) },
  });
  expect(
    await within(dialog).findByText(/The hub could not say what it would make: Invalid input/),
  ).toBeDefined();
  expect(within(dialog).getByText('Too long')).toBeDefined();
  const attach = within(dialog).getByRole('button', { name: /^Attach Postgres/ });
  expect(pressed(attach)).toBe(true);
  fireEvent.change(within(dialog).getByLabelText('Database 1'), { target: { value: 'shop' } });
  await waitFor(() => expect(pressed(attach)).toBe(false));
  await user.click(attach);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('POST', '/projects/7/service-attachments').at(-1)).toMatchObject({
    env: { host: 'POSTGRES_HOST', url: 'POSTGRES_DATABASE_URL', password: 'POSTGRES_PASSWORD' },
  });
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
    within(dialog).getByRole('button', { name: 'Drop storefront, unavailable' }),
  ).toBeDefined();
  expect(within(dialog).queryByRole('button', { name: 'Drop storefront' })).toBeNull();
  const save = within(dialog).getByRole('button', { name: 'Save' });
  expect(pressed(save)).toBe(true);

  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test' }));
  expect(
    within(dialog).getByText(
      'TEST_DATABASE_URL still carries storefront_test. Remove that variable here (you can add one for another database), then drop the database.',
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
});

// Bug: the edit sends something other than what the owner changed, sends it twice when the drop is
// pressed again while it is on its way, leaves focus on the page when a refusal puts Save back,
// drops a database with no confirm
// that names it, loses the draft when the hub refuses, hides the databases the hub dropped, or
// leaves the Credentials list showing a variable or database the edit removed. Tier: Medium (the
// edit flow, through the real HTTP calls).
test('edit confirms a drop, keeps the draft when the hub refuses, and shows what was dropped and the list it left', async () => {
  const user = userEvent.setup({ delay: null });
  const server = withTestDatabase();
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const dialog = await openEdit(user, 'Postgres 17');
  const reads = server.sent('GET', '/service-attachments').length;
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test' }));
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
  // a second Enter (a double press, a key repeat) lands on Cancel, which now names the warning, and
  // never on the button that drops
  save.focus();
  await user.keyboard('{Enter}{Enter}');
  expect(server.sent('PATCH', '/service-attachments/11')).toEqual([]);
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
  expect(document.activeElement).toBe(cancel);
  const warning = document.getElementById(cancel.getAttribute('aria-describedby') ?? '');
  // the warning names the variable that goes with the database
  expect(warning?.textContent).toContain(
    'Saving drops storefront_test on Postgres 17. Each goes with the scratch databases its tests make (storefront_test_*), and TEST_DATABASE_URL with them,',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test and save' }));
  expect(await within(dialog).findByText(carried)).toBeDefined();
  // nothing was dropped, and the drop button that held focus is gone: focus is on Save, in its place
  expect([server.attachments()[0]?.databases, document.activeElement]).toEqual([
    ['storefront', 'storefront_test'],
    within(dialog).getByRole('button', { name: 'Save' }),
  ]);

  // the refusal changed nothing the owner entered: the same edit goes again, and the hub takes it;
  // a second press while it is on its way sends nothing more
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  const held = server.holdNext('PATCH', '/service-attachments/11');
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test and save' }));
  await held.answered;
  await user.click(within(dialog).getByRole('button', { name: 'Saving…' }));
  held.release();
  expect(
    await within(dialog).findByText(
      /Dropped storefront_test and storefront_test_ci on Postgres 17/,
    ),
  ).toBeDefined();
  const patch = {
    rename: [{ id: 1100, envName: 'DB_HOSTNAME' }],
    remove: [1110],
    addDatabases: ['storefront_e2e'],
    removeDatabases: ['storefront_test'],
  };
  expect(server.sent('PATCH', '/service-attachments/11')).toEqual([patch, patch]);
  expect([
    within(dialog).getByLabelText<HTMLInputElement>('Database 2').value,
    within(dialog).getByLabelText<HTMLInputElement>('Host variable').value,
  ]).toEqual(['storefront_e2e', 'DB_HOSTNAME']);

  await user.click(within(dialog).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const row = screen.getByRole('listitem', { name: 'Postgres 17' });
  expect(row.textContent).toContain('storefront_e2e');
  expect(row.textContent).not.toContain('storefront_test');
  expect(screen.queryByText('TEST_DATABASE_URL')).toBeNull();
  // the saved answer was swapped in: nothing read the list again after it
  expect(server.sent('GET', '/service-attachments')).toHaveLength(reads);
});

// Bug: focus falls to the dialog or the page at a swap in the edit dialog: a new database row or
// the add-variable form opens without focus, a removed row or a closed form leaves focus nowhere, a
// removed variable's row offers nothing to take it back. Tier: Medium (the edit dialog's keyboard
// flow).
test('the edit dialog moves focus to what each add, remove or close leaves in its place', async () => {
  const user = userEvent.setup({ delay: null });
  const server = withTestDatabase();
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);
  const dialog = await openEdit(user, 'Postgres 17');
  const focused = (): string | null => document.activeElement?.getAttribute('aria-label') ?? null;

  await user.click(within(dialog).getByRole('button', { name: 'Add a database' }));
  expect(focused()).toBe('New database 1');
  await user.click(within(dialog).getByRole('button', { name: 'Remove new database 1' }));
  expect(focused()).toBe('Database 2');

  await user.click(within(dialog).getByRole('button', { name: 'Add a variable' }));
  const form = within(dialog).getByRole('group', { name: 'New variable' });
  expect(document.activeElement).toBe(within(form).getByRole('textbox', { name: 'Variable' }));
  await user.click(within(form).getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(
    within(dialog).getByRole('button', { name: 'Add a variable' }),
  );

  // a new variable removed while the form is open again: focus goes to the form's field
  await user.click(within(dialog).getByRole('button', { name: 'Add a variable' }));
  await user.keyboard('EXTRA_HOST');
  await user.click(within(dialog).getByRole('button', { name: 'Add variable' }));
  await user.click(within(dialog).getByRole('button', { name: 'Add a variable' }));
  await user.click(within(dialog).getByRole('button', { name: 'Remove new variable EXTRA_HOST' }));
  expect(focused()).toBe('Variable');
  await user.click(
    within(within(dialog).getByRole('group', { name: 'New variable' })).getByRole('button', {
      name: 'Cancel',
    }),
  );

  await user.click(
    within(dialog).getByRole('button', { name: 'Remove variable TEST_DATABASE_URL' }),
  );
  expect(focused()).toBe('Keep variable TEST_DATABASE_URL');
  expect(
    within(dialog).getByLabelText<HTMLInputElement>('URL variable TEST_DATABASE_URL').readOnly,
  ).toBe(true);
  await user.click(within(dialog).getByRole('button', { name: 'Keep variable TEST_DATABASE_URL' }));
  expect(focused()).toBe('Remove variable TEST_DATABASE_URL');
});

// Bug: an edit the hub refuses as a whole (a session holds the instance, so nothing can be dropped)
// shows no reason, because the refusal names no field the dialog renders. Tier: Medium (the edit
// flow's whole-form refusal, through the real HTTP calls).
test('an edit refused because a session holds the instance says why in the foot', async () => {
  const user = userEvent.setup({ delay: null });
  const server = credentials({
    attachments: [
      postgresAttachment({
        id: 11,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['storefront', 'storefront_test'],
        sessions: ['Storefront lead'],
      }),
    ],
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  const dialog = await openEdit(user, 'Postgres 17');
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test' }));
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await user.click(within(dialog).getByRole('button', { name: 'Drop storefront_test and save' }));
  const refusal = await within(dialog).findByRole('alert');
  expect(refusal.textContent).toBe(
    'A Storefront session is using Postgres; try again when it ends.',
  );
  expect(server.attachments()[0]?.databases).toEqual(['storefront', 'storefront_test']);
});

// Bug: Remove is pressable while a session holds the instance (the hub refuses after the owner
// confirmed), says nothing of who holds it, removes without listing the databases it drops, or a
// failed attachment shows no reason or the wrong next step: a password the hub's key cannot open
// told the next start retries it (it never cures), or a retryable one told to remove and lose its
// data. Tier: Medium (the remove flow, through the real HTTP calls).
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
        failureKind: 'provision',
      }),
      postgresAttachment({
        id: 13,
        projectId: 7,
        projectName: 'Storefront',
        databases: ['reports'],
        version: '15',
        failure:
          "its password will not open with the hub's key, so the hub cannot sign in as the project's user.",
        failureKind: 'password',
      }),
    ],
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/7/credentials" />);

  // the cause is the hub's; what comes next is said once, by the kind of failure
  const sealed = await screen.findByRole('listitem', { name: 'Postgres 15' });
  expect(within(sealed).getByRole('alert').textContent).toBe(
    "Its user or databases could not be made on Postgres 15: its password will not open with the hub's key, so the hub cannot sign in as the project's user. Trying again will not help. To go on, remove the attachment and attach it again; removing it removes Storefront’s whole Postgres instance, its container and data volume, including any database not listed on it.",
  );

  const blocked = await openEdit(user, 'Postgres 17');
  const remove = within(blocked).getByRole('button', { name: 'Remove Postgres 17, unavailable' });
  // the wrapper takes the press and sends nothing
  await user.click(remove);
  expect(server.sent('DELETE', '/service-attachments/11')).toHaveLength(0);
  expect(remove.getAttribute('aria-description')).toBe(
    '2 Storefront sessions are using it: Storefront lead and Checkout fixer. Remove it when they end.',
  );
  // the reason is on screen too, not only in the blocked button's description (a phone has no hover)
  expect(
    within(blocked).getByText(
      'Remove is blocked. 2 Storefront sessions are using it: Storefront lead and Checkout fixer. Remove it when they end.',
    ),
  ).toBeDefined();
  await user.click(within(blocked).getByRole('button', { name: 'Cancel' }));

  const failed = await openEdit(user, 'Postgres 16');
  expect(
    within(failed).getByText(/Its user or databases could not be made on Postgres 16:/)
      .parentElement?.textContent,
  ).toBe(
    'Its user or databases could not be made on Postgres 16: Postgres refused the user: role "hub_p7" cannot be created. The next Storefront session start tries once to make it again; sessions fail to start until that works.',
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
