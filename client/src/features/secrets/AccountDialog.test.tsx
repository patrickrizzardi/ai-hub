import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { sessionEntry } from '../sessions/testServer';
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

const gitToken = secretView(40, {
  kind: 'git',
  name: 'GitHub token',
  projectId: null,
  envName: null,
});

/** Personal is the default and holds ai-hub; Work already holds Storefront. */
const server = (): ReturnType<typeof fakeSecretsServer> =>
  fakeSecretsServer(
    {
      accounts: [
        accountView(1, 'Claude · Personal', { isDefault: true }),
        accountView(2, 'Claude · Work'),
      ],
      secrets: [gitToken],
      sessions: [
        sessionEntry('55555555-5555-4555-8555-555555555555', {
          title: 'Checkout fixer',
          accountId: 2,
          accountName: 'Claude · Work',
          accountSource: 'project',
          state: 'running',
        }),
      ],
    },
    (library) => library.projects.push({ ...storefront, accountId: 2 }),
  );

const card = (name: string): HTMLElement => screen.getByRole('article', { name });

// Bug: a project picked in the Combobox is not sent, or is sent without the ones already on the
// account; an option hides which account the project runs on now; Make default does not send
// makeDefault, or the old default keeps its badge (or the project it lost) until a reload because
// the answer was not swapped in. Tier: Medium (the account dialog's save flow).
test('the account dialog moves a project onto the account through the Combobox and makes it the default', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  render(<SecretsHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Edit Claude · Work' }));
  const dialog = await screen.findByRole('dialog', { name: 'Claude · Work' });
  expect(within(dialog).getByText('Checkout fixer')).toBeDefined();
  await user.click(within(dialog).getByRole('combobox', { name: 'Projects that use it' }));
  const options = within(dialog).getByRole('listbox', { name: 'Projects that use it' });
  expect(within(options).getByRole('option', { name: /ai-hub/ }).textContent).toContain(
    'on Claude · Personal',
  );
  expect(within(options).getByRole('option', { name: /Storefront/ }).textContent).toContain(
    'on this account',
  );
  await user.click(within(options).getByRole('option', { name: /ai-hub/ }));
  expect(within(dialog).getByRole('button', { name: 'Remove ai-hub' })).toBeDefined();
  expect(within(dialog).getByText('2 of 2')).toBeDefined();
  await user.click(within(dialog).getByRole('switch', { name: /Make this the default/ }));
  await user.click(within(dialog).getByRole('button', { name: 'Save account' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // the project it already held is sent with the new one, or the save would take it off
  expect(hub.sent('PATCH', '/accounts/2')).toEqual([{ makeDefault: true, projectIds: [2, 1] }]);
  expect(within(card('Claude · Work')).getByText('Default')).toBeDefined();
  expect(within(card('Claude · Work')).getByText('ai-hub')).toBeDefined();
  expect(within(card('Claude · Work')).getByText('Storefront')).toBeDefined();
  expect(within(card('Claude · Personal')).queryByText('Default')).toBeNull();
  expect(within(card('Claude · Personal')).getByText(/No project runs on it yet/)).toBeDefined();
  expect(hub.sent('GET', '/accounts')).toHaveLength(1);
});

// Bug: Remove token deletes the account or leaves the token, its confirm hides who is on the
// account right now, the card keeps showing a sealed token afterwards, or a delete the hub refuses
// closes the dialog without its reasons. Tier: Medium (the account's token and delete flows;
// DELETE /accounts/:id/token is mocked here to the contract server/transport/http/accounts.ts
// documents).
test('removing the token keeps the account as needing one, and a refused delete shows the reasons', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  const reason =
    '1 session ran on it, and deleting it would delete that session with its transcripts and usage.';
  const isDefault = 'It is the default. Make another account the default first.';
  hub.refuseDelete('/accounts/2', [isDefault, reason]);
  render(<SecretsHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Edit Claude · Work' }));
  const dialog = await screen.findByRole('dialog', { name: 'Claude · Work' });
  await user.click(within(dialog).getByRole('button', { name: 'Remove token' }));
  const confirm = within(dialog).getByRole('group', { name: 'Remove the token' });
  expect(confirm.textContent).toContain('The account stays');
  expect(confirm.textContent).toContain('Running on it now: Checkout fixer');
  await user.click(within(confirm).getByRole('button', { name: 'Remove token' }));

  await within(dialog).findByText(/No token: no session can run on this account/);
  expect(hub.sent('DELETE', '/accounts/2/token')).toEqual([undefined]);
  // the button that held focus is gone: focus is on the empty token field, and the removal is said
  expect(document.activeElement === within(dialog).getByLabelText('Token')).toBe(true);
  expect(
    within(dialog)
      .getByText('Token removed from Claude · Work. It has no token now.')
      .getAttribute('role'),
  ).toBe('status');

  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await user.click(within(dialog).getByRole('button', { name: 'Delete Claude · Work' }));
  const refusal = await within(dialog).findByRole('alert');
  expect(refusal.textContent).toContain(reason);
  // advice goes with the reason it fits: none under the default (removing its token would fail
  // every session), and on an account with no token (removed above) no "remove its token"
  const [first, second] = within(refusal).getAllByRole('listitem');
  expect(first?.textContent).toBe(isDefault);
  expect(second?.textContent).toContain('nothing can run on it');
  expect(refusal.textContent).not.toContain('remove its token');
  expect(
    within(dialog)
      .getByRole('button', { name: 'Delete, unavailable' })
      .getAttribute('aria-disabled'),
  ).toBe('true');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  const required = screen.getByRole('article', { name: 'Claude · Work has no token' });
  expect(within(required).getByText('Required')).toBeDefined();
  expect(within(required).getByRole('button', { name: 'Add token' })).toBeDefined();
});

// Bug: Test asks about the saved token while a new one is being typed, so the old answer reads as a
// verdict on the new one; a token typed and then hidden is still sent; a replaced token is still in
// the box when the dialog opens again; or a Save sends fields that did not change. Tier: Medium
// (the account dialog's token flow; the token is the secret that carries money).
test('a new token is sent only while its field shows, and Test waits for it to be saved', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  render(<SecretsHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Edit Claude · Work' }));
  let dialog = await screen.findByRole('dialog', { name: 'Claude · Work' });
  await user.click(within(dialog).getByRole('button', { name: 'Replace token' }));
  fireEvent.change(within(dialog).getByLabelText(/^New token/), {
    target: { value: 'sk-ant-oat01-typed' },
  });
  // typing a new token: Test is held, and says what it would ask about
  const testButton = within(dialog).getByRole('button', { name: 'Test token' });
  expect(testButton.getAttribute('aria-disabled')).toBe('true');
  const typingHint = within(dialog).getByText(
    'Tests the saved token. Save first to test the new one.',
  );
  // the held button points at the line that says why
  expect(testButton.getAttribute('aria-describedby')).toBe(typingHint.id);
  await user.click(testButton);
  expect(hub.sent('POST', '/accounts/2/test')).toEqual([]);

  // hiding the field drops what was typed; the save sends the rename alone
  await user.click(within(dialog).getByRole('button', { name: 'Keep this token' }));
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Claude · Lab' } });
  await user.click(within(dialog).getByRole('button', { name: 'Save account' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hub.sent('PATCH', '/accounts/2')).toEqual([{ name: 'Claude · Lab' }]);

  // replacing it for real sends the token, and the next dialog opens with an empty field
  await user.click(screen.getByRole('button', { name: 'Replace the token for Claude · Lab' }));
  dialog = await screen.findByRole('dialog', { name: 'Claude · Lab' });
  fireEvent.change(within(dialog).getByLabelText(/^New token/), {
    target: { value: 'sk-ant-oat01-second' },
  });
  await user.click(within(dialog).getByRole('button', { name: 'Save account' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hub.sent('PATCH', '/accounts/2')[1]).toEqual({ token: 'sk-ant-oat01-second' });
  await user.click(screen.getByRole('button', { name: 'Replace the token for Claude · Lab' }));
  dialog = await screen.findByRole('dialog', { name: 'Claude · Lab' });
  expect(within(dialog).getByLabelText<HTMLInputElement>(/^New token/).value).toBe('');
  expect(document.body.textContent).not.toContain('sk-ant-oat01');
});

// Bug: a new account is saved without the token typed for it, or the Add dialog opens again with it
// still in the box; a delete the hub accepts leaves the card until a reload; or, while the sessions
// cannot be read, the dialog and the remove-token confirm claim "None running". Tier: Medium (the
// account's create and delete flows, and the one state that must not claim an empty list).
test('an account is added with its token, deleted without a reload, and no dialog claims none are running while the sessions cannot be read', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  hub.failNext('GET', '/sessions', 500, { error: 'The hub could not list sessions' });
  render(<SecretsHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add account' }));
  let add = await screen.findByRole('dialog', { name: 'Add a Claude account' });
  fireEvent.change(within(add).getByLabelText('Name'), { target: { value: 'Claude · Lab' } });
  fireEvent.change(within(add).getByLabelText(/^Token/), {
    target: { value: 'sk-ant-oat01-lab' },
  });
  await user.click(within(add).getByRole('button', { name: 'Save account' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hub.sent('POST', '/accounts')).toEqual([
    { name: 'Claude · Lab', token: 'sk-ant-oat01-lab', makeDefault: false },
  ]);
  expect(screen.getByRole('article', { name: 'Claude · Lab' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Add account' }));
  add = await screen.findByRole('dialog', { name: 'Add a Claude account' });
  expect(within(add).getByLabelText<HTMLInputElement>('Name').value).toBe('');
  expect(within(add).getByLabelText<HTMLInputElement>(/^Token/).value).toBe('');
  await user.click(within(add).getByRole('button', { name: 'Cancel' }));

  await user.click(screen.getByRole('button', { name: 'Edit Claude · Lab' }));
  const dialog = await screen.findByRole('dialog', { name: 'Claude · Lab' });
  expect(within(dialog).queryByText('None running.')).toBeNull();
  expect(within(dialog).getByText(/could not be read/)).toBeDefined();
  const remove = within(dialog).getByRole('button', { name: 'Remove token' });
  await user.click(remove);
  const confirm = within(dialog).getByRole('group', { name: 'Remove the token' });
  expect(confirm.textContent).not.toContain('No session is running');
  expect(confirm.textContent).toContain('could not be checked');
  // keeping it puts focus back on the button the confirm replaced
  await user.click(within(confirm).getByRole('button', { name: 'Keep it' }));
  expect(
    document.activeElement === within(dialog).getByRole('button', { name: 'Remove token' }),
  ).toBe(true);

  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await user.click(within(dialog).getByRole('button', { name: 'Delete Claude · Lab' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('article', { name: 'Claude · Lab' })).toBeNull();
  expect(hub.sent('DELETE', '/accounts/5002')).toHaveLength(1);
  expect(hub.sent('GET', '/accounts')).toHaveLength(1);
});

// Bug: a push that moves a project onto the account while its dialog is open makes a rename-only
// Save send the old project list, which takes the project off again. Tier: High (a write that moves
// projects between the accounts that decide which token every session runs on).
test('a rename-only save sends no project list, even after a push moved one onto the account', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  render(<SecretsHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Edit Claude · Work' }));
  const dialog = await screen.findByRole('dialog', { name: 'Claude · Work' });
  // ai-hub moves onto Work from another window while this dialog is open
  await hub.push({
    type: 'rowUpdated',
    kind: 'account',
    row: {
      ...accountView(2, 'Claude · Work', { updatedAt: '2026-10-02T09:00:00.000Z' }),
      projectIds: [1, 2],
    },
  });
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Claude · Lab' } });
  await user.click(within(dialog).getByRole('button', { name: 'Save account' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hub.sent('PATCH', '/accounts/2')).toEqual([{ name: 'Claude · Lab' }]);
});

// Bug: while a token is being removed the dialog can still be saved, cancelled or deleted from, so
// two writes race on one account. Tier: Medium (the account dialog's removal, a write that stops
// every session on the account).
test('while a token is being removed the dialog holds Cancel, Save and Delete', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  render(<SecretsHarness transport={hub.transport} />);
  const release = hub.holdNext('DELETE', '/accounts/2/token');

  await user.click(await screen.findByRole('button', { name: 'Edit Claude · Work' }));
  const dialog = await screen.findByRole('dialog', { name: 'Claude · Work' });
  await user.click(within(dialog).getByRole('button', { name: 'Remove token' }));
  const confirm = within(dialog).getByRole('group', { name: 'Remove the token' });
  await user.click(within(confirm).getByRole('button', { name: 'Remove token' }));

  expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(
    true,
  );
  expect(
    within(dialog).getByRole('button', { name: 'Save account' }).getAttribute('aria-disabled'),
  ).toBe('true');
  expect(within(dialog).getByRole('button', { name: 'Delete' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
  release();
  await within(dialog).findByText(/No token: no session can run on this account/);
  expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(
    false,
  );
});

test('High: Add account sends a name over the length the hub takes, which the hub answers 400', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = server();
  render(<SecretsHarness transport={hub.transport} />);

  await user.click(await screen.findByRole('button', { name: 'Add account' }));
  const add = await screen.findByRole('dialog', { name: 'Add a Claude account' });
  fireEvent.change(within(add).getByLabelText('Name'), { target: { value: 'n'.repeat(200) } });
  expect(within(add).getByRole('alert').textContent).toBe('Use at most 120 characters.');
  const save = within(add).getByRole('button', { name: 'Save account' });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  await user.click(save);
  expect(hub.sent('POST', '/accounts')).toHaveLength(0);

  fireEvent.change(within(add).getByLabelText('Name'), { target: { value: 'n'.repeat(120) } });
  expect(within(add).queryByRole('alert')).toBeNull();
  await user.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hub.sent('POST', '/accounts')).toHaveLength(1);
});
