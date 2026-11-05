import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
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
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-01T09:00:00.000Z',
};

const npmToken = secretView(31, {
  projectId: 2,
  envName: 'NPM_TOKEN',
  name: 'Package registry token',
  expiresAt: '2026-11-15T00:00:00Z',
  expiresInDays: 12,
});
const gitToken = secretView(40, {
  kind: 'git',
  name: 'GitHub token',
  projectId: null,
  envName: null,
});

/** The table row that holds `text`. */
const rowOf = (text: string): HTMLElement => {
  const row = screen.getByText(text).closest('[role="row"]');
  if (!(row instanceof HTMLElement)) {
    throw new Error(`No row holds ${text}`);
  }
  return row;
};

// Bug: a new secret goes out with a variable that is not the one shown (or with none), or into
// another project because the dialog opened on its Project select and the typed name picked one, the page
// re-reads the list instead of swapping the answer in, a saved value shows anywhere on the page, is
// still in the box when the dialog opens again, or stays in the page's mutation cache after the
// dialog closes, or a secret due within 30 days is not flagged on its row and in the count line. Tier: Medium (the Secrets page's
// main flow).
test('a secret is added and replaced without its value coming back, and a near expiry is flagged', async () => {
  const user = userEvent.setup({ delay: null });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const server = fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [npmToken, gitToken],
    },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} client={client} />);

  await screen.findByRole('table', { name: 'Project secrets' });
  expect(within(rowOf('NPM_TOKEN')).getByText('In 12 days')).toBeDefined();
  expect(screen.getByText('1 expiring')).toBeDefined();
  // the sidebar counts it too, as text a screen reader reads in the link's name
  expect(
    within(screen.getByRole('navigation', { name: 'Settings' })).getByText('1 need you'),
  ).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Add a secret to Storefront' }));
  const add = await screen.findByRole('dialog', { name: 'Add a project secret' });
  expect(within(add).getByText('Filled in because you opened this from Storefront.')).toBeDefined();
  // the dialog opens on Friendly name, past the Project select: a letter typed into a Radix select
  // picks the project it starts ('a' is ai-hub), so typing a name would move the secret
  await user.keyboard('API test key');
  expect([
    within(add).getByRole('combobox', { name: 'Project' }).textContent,
    within(add).getByLabelText<HTMLInputElement>('Environment variable').value,
  ]).toEqual(['Storefront', 'API_TEST_KEY']);
  fireEvent.change(within(add).getByLabelText('Value'), { target: { value: 'sk_test_first' } });
  await user.click(within(add).getByRole('button', { name: 'Save secret' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('POST', '/secrets')).toEqual([
    {
      kind: 'project',
      projectId: 2,
      envName: 'API_TEST_KEY',
      name: 'API test key',
      value: 'sk_test_first',
      expiresAt: null,
      plain: false,
    },
  ]);
  expect(within(rowOf('API_TEST_KEY')).getByText('API test key')).toBeDefined();
  expect(server.sent('GET', '/secrets')).toHaveLength(1);
  // the dialog that saved it is gone; the next one opens empty
  await user.click(screen.getByRole('button', { name: 'Add a secret to Storefront' }));
  const again = await screen.findByRole('dialog', { name: 'Add a project secret' });
  expect(within(again).getByLabelText<HTMLTextAreaElement>('Value').value).toBe('');
  expect(within(again).getByLabelText<HTMLInputElement>('Friendly name').value).toBe('');
  await user.click(within(again).getByRole('button', { name: 'Cancel' }));

  await user.click(screen.getByRole('button', { name: 'Replace NPM_TOKEN' }));
  let replace = await screen.findByRole('dialog', { name: 'Replace NPM_TOKEN' });
  fireEvent.change(within(replace).getByLabelText('New value'), {
    target: { value: 'npm_second\nline two' },
  });
  expect(within(replace).getByText(/2 lines · line breaks are kept exactly/)).toBeDefined();
  await user.click(within(replace).getByRole('button', { name: 'Replace value' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/31')).toEqual([{ value: 'npm_second\nline two' }]);
  expect(within(rowOf('NPM_TOKEN')).getByText('multi-line')).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Replace NPM_TOKEN' }));
  replace = await screen.findByRole('dialog', { name: 'Replace NPM_TOKEN' });
  expect(within(replace).getByLabelText<HTMLTextAreaElement>('New value').value).toBe('');
  // Replace says what an empty expiry does
  expect(within(replace).getByText(/Empty keeps the current expiry, 15 Nov/)).toBeDefined();
  await user.click(within(replace).getByRole('button', { name: 'Cancel' }));

  expect(document.body.textContent).not.toContain('npm_second');
  expect(document.body.textContent).not.toContain('sk_test_first');
  // the mutations that carried a value are gone from the cache with their dialogs
  await waitFor(() => {
    const held = JSON.stringify(
      client
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    );
    expect(held).not.toContain('npm_second');
    expect(held).not.toContain('sk_test_first');
  });
});

// Bug: an edit sends fields that did not change (or cannot clear an expiry), the table stays
// filtered to an Expiring chip that is gone once its last secret stops being due, and shows nothing,
// or Replace leaves the expiry for Edit so the amber nudge finishes half the job. Tier: Medium (the
// Edit and Replace dialogs' saves and the filter chips).
test('an edit sends only what changed, and the table leaves the Expiring filter when nothing is due', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [npmToken, gitToken],
    },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);
  await screen.findByRole('table', { name: 'Project secrets' });

  // Edit sends only what changed: a rename alone, then the expiry cleared alone
  await user.click(screen.getByRole('button', { name: 'Edit NPM_TOKEN' }));
  let edit = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  expect(within(edit).getByLabelText<HTMLTextAreaElement>(/^New value/).value).toBe('');
  fireEvent.change(within(edit).getByLabelText('Friendly name'), {
    target: { value: 'Registry token' },
  });
  await user.click(within(edit).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/31')[0]).toEqual({ name: 'Registry token' });
  // filtered to Expiring when its last secret stops being due: the table goes back to All
  await user.click(screen.getByRole('button', { name: /^Expiring/ }));
  await user.click(screen.getByRole('button', { name: 'Edit NPM_TOKEN' }));
  edit = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  fireEvent.change(within(edit).getByLabelText(/^Expires/), { target: { value: '' } });
  await user.click(within(edit).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/31')[1]).toEqual({ expiresAt: null });
  // the last flagged secret is gone from the count line and the Expiring chip, and the rows stay
  expect(screen.queryByText('1 expiring')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Expiring/ })).toBeNull();
  expect(within(rowOf('NPM_TOKEN')).getByText('Registry token')).toBeDefined();

  // Replace can set the new expiry with the new value, so the amber nudge finishes the job
  await user.click(screen.getByRole('button', { name: 'Replace NPM_TOKEN' }));
  const replace = await screen.findByRole('dialog', { name: 'Replace NPM_TOKEN' });
  fireEvent.change(within(replace).getByLabelText('New value'), { target: { value: 'npm_third' } });
  fireEvent.change(within(replace).getByLabelText(/^New expiry/), {
    target: { value: '2027-03-01' },
  });
  await user.click(within(replace).getByRole('button', { name: 'Replace value' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/31')[2]).toEqual({
    value: 'npm_third',
    expiresAt: '2027-03-01T00:00:00Z',
  });
  expect(within(rowOf('NPM_TOKEN')).getByText('1 Mar')).toBeDefined();
});

// Bug: a delete the hub refuses closes the dialog or says only "409", so the owner never learns
// what still uses the token; the reasons show only in a tooltip a phone cannot open; focus is lost
// to the page when the confirm replaces the Delete button; a delete the hub accepts leaves the row
// until a reload; or a Test's answer never shows, or shows accepted for a refused token. Tier:
// Medium (the refusal, the accepted delete and the one result a caller handles differently).
test('a delete the hub refuses shows its reasons as text, one it accepts drops the row, and Test shows what the check answered', async () => {
  const user = userEvent.setup({ delay: null });
  const reason =
    'ai-hub clones and fetches with it. Replace the token instead, or delete those projects first.';
  const server = fakeSecretsServer(
    {
      accounts: [
        accountView(1, 'Claude · Personal', { isDefault: true }),
        accountView(2, 'Claude · Work', { token: null }),
      ],
      secrets: [gitToken, npmToken],
    },
    (library) => library.projects.push(storefront),
  );
  server.refuseDelete('/secrets/40', [reason]);
  render(<SecretsHarness transport={server.transport} />);

  // an account with no token stands in its own Required card
  const required = await screen.findByRole('article', { name: 'Claude · Work has no token' });
  expect(within(required).getByText('Required')).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Replace the GitHub token' }));
  const dialog = await screen.findByRole('dialog', { name: 'GitHub token' });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  // focus moves to the new step's safe button, never onto the one that deletes
  expect(document.activeElement === within(dialog).getByRole('button', { name: 'Keep it' })).toBe(
    true,
  );
  await user.click(within(dialog).getByRole('button', { name: 'Delete the GitHub token' }));

  const refusal = await within(dialog).findByRole('alert');
  expect(document.activeElement === refusal).toBe(true);
  expect(refusal.textContent).toContain('the GitHub token can’t be deleted');
  expect(refusal.textContent).toContain(reason);
  // the stop that stands for the off Delete has a name and says it is off
  expect(
    within(dialog)
      .getByRole('button', { name: 'Delete, unavailable' })
      .getAttribute('aria-disabled'),
  ).toBe('true');
  expect(screen.getByRole('dialog', { name: 'GitHub token' })).toBe(dialog);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  // a delete the hub accepts takes the row out of the page with no reload
  const reads = server.sent('GET', '/secrets').length;
  await user.click(screen.getByRole('button', { name: 'Edit NPM_TOKEN' }));
  const edit = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  await user.click(within(edit).getByRole('button', { name: 'Delete' }));
  await user.click(within(edit).getByRole('button', { name: 'Delete NPM_TOKEN' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByText('NPM_TOKEN')).toBeNull();
  expect(server.sent('DELETE', '/secrets/31')).toHaveLength(1);
  expect(server.sent('GET', '/secrets')).toHaveLength(reads);

  server.nextTest('refused');
  const card = screen.getByRole('article', { name: 'Claude · Personal' });
  await user.click(within(card).getByRole('button', { name: 'Test' }));
  expect(await within(card).findByText('Refused: Claude did not accept the token')).toBeDefined();
  expect(server.sent('POST', '/accounts/1/test')).toHaveLength(1);
  expect(within(card).getByRole('button', { name: 'Test again' })).toBeDefined();
});

// Bug: the GitHub token is saved under the wrong kind or never shows on its card, or a saved token
// is still in the box when the dialog opens again. Tier: Medium (the GitHub token's add and replace
// flow; a token is the secret that clones every repository).
test('the GitHub token is added and replaced without its value coming back', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    { accounts: [accountView(1, 'Claude · Personal', { isDefault: true })] },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add GitHub token' }));
  let dialog = await screen.findByRole('dialog', { name: 'Add the GitHub token' });
  fireEvent.change(within(dialog).getByLabelText('Token'), { target: { value: 'ghp_first' } });
  await user.click(within(dialog).getByRole('button', { name: 'Save token' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('POST', '/secrets')).toEqual([
    { kind: 'git', value: 'ghp_first', expiresAt: null },
  ]);

  await user.click(screen.getByRole('button', { name: 'Replace the GitHub token' }));
  dialog = await screen.findByRole('dialog', { name: 'GitHub token' });
  expect(within(dialog).getByLabelText<HTMLInputElement>(/^New token/).value).toBe('');
  fireEvent.change(within(dialog).getByLabelText(/^New token/), {
    target: { value: 'ghp_second' },
  });
  await user.click(within(dialog).getByRole('button', { name: 'Save token' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/5001')).toEqual([{ value: 'ghp_second' }]);
  await user.click(screen.getByRole('button', { name: 'Replace the GitHub token' }));
  dialog = await screen.findByRole('dialog', { name: 'GitHub token' });
  expect(within(dialog).getByLabelText<HTMLInputElement>(/^New token/).value).toBe('');
  expect(document.body.textContent).not.toContain('ghp_');
});

// Bug: a pushed secret is dropped because the socket reads its string times as dates (its fresh
// lastUsedAt never shows), a pushed account never reaches its card, an older copy of an account
// overwrites a newer one, or a failed background re-read replaces the page with an error and
// unmounts the dialog the owner is typing in. Tier: Medium (the page's live updates).
test('a pushed secret and account land on the page, and a failed re-read leaves an open dialog alone', async () => {
  const user = userEvent.setup({ delay: null });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const personal = accountView(1, 'Claude · Personal', {
    isDefault: true,
    updatedAt: '2026-10-02T09:00:00.000Z',
  });
  const server = fakeSecretsServer(
    { accounts: [personal], secrets: [npmToken, gitToken] },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} client={client} />);
  await screen.findByRole('table', { name: 'Project secrets' });
  expect(within(rowOf('NPM_TOKEN')).getByText('never')).toBeDefined();

  // the hub read the secret five minutes ago
  await server.push({
    type: 'rowUpdated',
    kind: 'secret',
    row: { ...npmToken, lastUsedAt: new Date(Date.now() - 5 * 60_000).toISOString() },
  });
  expect(within(rowOf('NPM_TOKEN')).getByText('5m ago')).toBeDefined();

  // an older copy of the account's token (a late answer) never replaces the newer view on its card
  const personalToken = personal.token;
  if (personalToken === null) {
    throw new Error('The fixture account has no token');
  }
  await server.push({
    type: 'rowUpdated',
    kind: 'secret',
    row: {
      ...personalToken,
      lastUsedAt: new Date(Date.now() - 9 * 60_000).toISOString(),
      updatedAt: '2026-10-05T09:00:00.000Z',
    },
  });
  expect(
    within(screen.getByRole('article', { name: 'Claude · Personal' })).getByText('9m ago'),
  ).toBeDefined();
  await server.push({
    type: 'rowUpdated',
    kind: 'secret',
    row: { ...personalToken, lastUsedAt: null, updatedAt: '2026-10-04T09:00:00.000Z' },
  });
  expect(
    within(screen.getByRole('article', { name: 'Claude · Personal' })).getByText('9m ago'),
  ).toBeDefined();

  // the account was renamed elsewhere; an older copy arriving afterwards changes nothing
  await server.push({
    type: 'rowUpdated',
    kind: 'account',
    row: { ...personal, name: 'Claude · Main', updatedAt: '2026-10-03T09:00:00.000Z' },
  });
  expect(screen.getByRole('article', { name: 'Claude · Main' })).toBeDefined();
  await server.push({
    type: 'rowUpdated',
    kind: 'account',
    row: { ...personal, name: 'Claude · Stale', updatedAt: '2026-10-01T09:00:00.000Z' },
  });
  expect(screen.queryByRole('article', { name: 'Claude · Stale' })).toBeNull();
  expect(screen.getByRole('article', { name: 'Claude · Main' })).toBeDefined();

  // a re-read that fails while a dialog is open: the page and the dialog stay
  await user.click(screen.getByRole('button', { name: 'Edit NPM_TOKEN' }));
  const dialog = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  fireEvent.change(within(dialog).getByLabelText('Friendly name'), {
    target: { value: 'Half typed' },
  });
  server.failNext('GET', '/secrets', 500, { error: 'The hub is down' });
  await act(async () => client.refetchQueries({ queryKey: ['secrets', 'list'] }));
  expect(screen.queryByText('The secrets could not be loaded')).toBeNull();
  expect(screen.getByRole('dialog', { name: 'NPM_TOKEN' })).toBe(dialog);
  expect(within(dialog).getByLabelText<HTMLInputElement>('Friendly name').value).toBe('Half typed');
});

// Bug: a link to /settings/secrets#git-access lands at the top because the page is a spinner while
// its data loads and nothing looks at the hash afterwards. Tier: Medium (the link from a project's
// Credentials section to the Git access group).
test('a #hash in the address scrolls to its group once the page has loaded, not before', async () => {
  const scrolled: Array<string> = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this.id);
  };
  try {
    const server = fakeSecretsServer(
      { accounts: [accountView(1, 'Claude · Personal', { isDefault: true })], secrets: [gitToken] },
      (library) => library.projects.push(storefront),
    );
    render(<SecretsHarness transport={server.transport} entry="/settings/secrets#git-access" />);
    expect(scrolled).toEqual([]);
    await screen.findByRole('article', { name: 'GitHub token' });
    await waitFor(() => expect(scrolled).toEqual(['git-access']));
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

// Bug: Make default's button unmounts as it works, so focus drops to the page and a screen reader
// hears nothing. Tier: Medium (the account card's one-click change of what every project follows).
test('Make default moves focus to the card and says the account is the default', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer({
    accounts: [
      accountView(1, 'Claude · Personal', { isDefault: true }),
      accountView(2, 'Claude · Work'),
    ],
  });
  render(<SecretsHarness transport={server.transport} />);

  const work = await screen.findByRole('article', { name: 'Claude · Work' });
  // happy-dom drops focus when a sibling node is removed, as no browser does, so the test watches
  // where focus was sent
  const focusedTo: Array<string> = [];
  const { focus } = HTMLElement.prototype;
  HTMLElement.prototype.focus = function track(this: HTMLElement, ...rest: []): void {
    focusedTo.push(`${this.tagName} ${this.textContent}`);
    focus.apply(this, rest);
  };
  await user.click(within(work).getByRole('button', { name: 'Make default' }));
  const said = await within(work).findByText('Claude · Work is now the default');
  expect(said.getAttribute('role')).toBe('status');
  expect(within(work).queryByRole('button', { name: 'Make default' })).toBeNull();
  HTMLElement.prototype.focus = focus;
  expect(focusedTo).toContain('H4 Claude · Work');
});

// Bug: after a dialog's delete removes the row that opened it, focus drops to the document, so a
// keyboard user starts again from the top. Tier: Low-risk glue with a keyboard cost, tested once
// because the fallback is shared by every dialog (the Dialog atom).
test('focus lands on the page heading when the row that opened a dialog is deleted', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    { accounts: [accountView(1, 'Claude · Personal', { isDefault: true })], secrets: [npmToken] },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Edit NPM_TOKEN' }));
  const dialog = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await user.click(within(dialog).getByRole('button', { name: 'Delete NPM_TOKEN' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() =>
    expect(
      document.activeElement === screen.getByRole('heading', { name: 'Secrets', level: 1 }),
    ).toBe(true),
  );
});

// Bug: a refusal that names a field the dialog does not show (the project of a new secret) is
// swallowed, so Save does nothing visible. Tier: Medium (a refusal a caller handles differently).
test('a refusal for a field the dialog does not show is worded in its foot', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    { accounts: [accountView(1, 'Claude · Personal', { isDefault: true })], secrets: [npmToken] },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add a secret to Storefront' }));
  const add = await screen.findByRole('dialog', { name: 'Add a project secret' });
  fireEvent.change(within(add).getByLabelText('Friendly name'), { target: { value: 'Key' } });
  fireEvent.change(within(add).getByLabelText('Value'), { target: { value: 'v' } });
  server.failNext('POST', '/secrets', 400, {
    error: 'The secret was refused',
    issues: [{ path: 'projectId', message: 'That project no longer exists' }],
  });
  await user.click(within(add).getByRole('button', { name: 'Save secret' }));
  expect((await within(add).findByRole('alert')).textContent).toBe('That project no longer exists');
});

// Bug: the error page shows the moment one read fails while another is still loading, replacing a
// page that was about to come up. Tier: Medium (the page's load states).
test('the error page waits for every read to finish', async () => {
  const server = fakeSecretsServer({ accounts: [accountView(1, 'Claude · Personal')] });
  server.failNext('GET', '/accounts', 500, { error: 'The hub is down' });
  const release = server.holdNext('GET', '/secrets');
  render(<SecretsHarness transport={server.transport} />);

  await waitFor(() => expect(server.sent('GET', '/accounts')).toHaveLength(1));
  expect(screen.queryByText('The secrets could not be loaded')).toBeNull();
  release();
  expect(await screen.findByText('The secrets could not be loaded')).toBeDefined();
});

// Bug: a variable flipped to plain still shows no value (the row ignores the view's value), one
// flipped back to secret keeps showing the value it had, the flip is sent with fields that did not
// change, the dialog never says when the flip takes effect, or the GitHub token offers a plain
// choice the hub would refuse. Tier: Medium (the flip is a page flow; what the hub scrubs is
// server-side).
test('the owner flips a variable to plain and sees its value, then back to a secret and it is gone', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSecretsServer(
    {
      accounts: [accountView(1, 'Claude · Personal', { isDefault: true })],
      secrets: [npmToken, gitToken],
      values: { 31: 'npm_example_value' },
    },
    (library) => library.projects.push(storefront),
  );
  render(<SecretsHarness transport={server.transport} />);
  await screen.findByRole('table', { name: 'Project secrets' });
  expect(screen.queryByText('npm_example_value')).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Replace the GitHub token' }));
  const git = await screen.findByRole('dialog', { name: 'GitHub token' });
  expect(within(git).queryByRole('radiogroup', { name: 'Kind' })).toBeNull();
  await user.click(within(git).getByRole('button', { name: 'Cancel' }));

  await user.click(screen.getByRole('button', { name: 'Edit NPM_TOKEN' }));
  let edit = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  expect(within(edit).getByRole('radio', { name: 'Secret' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  await user.click(within(edit).getByRole('radio', { name: 'Plain' }));
  expect(
    within(edit).getByText(
      'Agents’ output stops hiding this value from the next turn, and it is shown on this page.',
    ),
  ).toBeDefined();
  await user.click(within(edit).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/31')).toEqual([{ plain: true }]);
  const row = rowOf('NPM_TOKEN');
  expect(within(row).getByText('npm_example_value')).toBeDefined();
  expect(within(row).getByText('Plain')).toBeDefined();
  expect(within(row).getByRole('button', { name: 'Copy NPM_TOKEN' })).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Edit NPM_TOKEN' }));
  edit = await screen.findByRole('dialog', { name: 'NPM_TOKEN' });
  await user.click(within(edit).getByRole('radio', { name: 'Secret' }));
  expect(
    within(edit).getByText(
      'Agents’ output starts hiding this value from the next turn, and it is no longer shown on this page.',
    ),
  ).toBeDefined();
  await user.click(within(edit).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.sent('PATCH', '/secrets/31')[1]).toEqual({ plain: false });
  expect(screen.queryByText('npm_example_value')).toBeNull();
  expect(within(rowOf('NPM_TOKEN')).queryByText('Plain')).toBeNull();
});
