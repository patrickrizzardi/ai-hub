import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { MISMATCH } from './logic/passwordChange';
import { UNREACHABLE } from './logic/refusal';
import { fakeAuthServer, renderAuthApp } from './testServer';

afterEach(cleanup);

const grace = {
  name: 'Grace Hopper',
  email: 'grace@example.com',
  password: 'correct horse',
};

const descriptionOf = (input: HTMLElement): string | null =>
  document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent ?? null;

interface PasswordFields {
  readonly current: HTMLElement;
  readonly next: HTMLElement;
  readonly confirm: HTMLElement;
}

const passwordFields = (card: HTMLElement): PasswordFields => ({
  current: within(card).getByLabelText('Current password'),
  next: within(card).getByLabelText('New password'),
  confirm: within(card).getByLabelText('Confirm new password'),
});

const valuesOf = ({ current, next, confirm }: PasswordFields): Array<string> =>
  [current, next, confirm].map((input) => (input as HTMLInputElement).value);

// Bug: a short or mistyped new password sent to the hub, one of two problems hidden, a wrong current password left in its field or the cursor elsewhere, the new password lost on a refusal, an unreachable hub swallowed, the form live while the change waits, the typed passwords kept in the fields or the mutation cache after a change, focus left on the page after a change (the fieldset held the focused field), the success banner mounted with its live region (screen readers skip it) or never going. Tier: Medium (the change-password user flow; the checks themselves are passwordChange.test.ts).
test('change password: checks before sending, a wrong current password, an unreachable hub, then the change', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace], grace.email);
  const { app, client } = renderAuthApp(server.transport, '/settings/account');
  render(app);

  const card = await screen.findByRole('region', { name: 'Password' });
  const fields = passwordFields(card);
  const { current, next, confirm } = fields;
  expect([current, next, confirm].map((input) => input.getAttribute('autocomplete'))).toEqual([
    'current-password',
    'new-password',
    'new-password',
  ]);
  expect(descriptionOf(next)).toBe('At least 8 characters.');
  const fill = async (values: Array<string>): Promise<void> => {
    for (const [index, input] of [current, next, confirm].entries()) {
      await user.clear(input);
      await user.type(input, values[index] ?? '');
    }
  };
  const submit = async (): Promise<void> =>
    user.click(within(card).getByRole('button', { name: 'Change password' }));

  await fill([grace.password, 'hub2026', 'hub2027']);
  await submit();

  expect([
    descriptionOf(next),
    descriptionOf(confirm),
    next.getAttribute('aria-invalid'),
    confirm.getAttribute('aria-invalid'),
  ]).toEqual(['Password must be at least 8 characters.', MISMATCH, 'true', 'true']);
  await waitFor(() => expect(document.activeElement).toBe(next));
  expect(server.requests.some((request) => request.path === '/auth/password')).toBe(false);

  await fill(['not my password', 'staple horse', 'staple horse']);
  await submit();

  await within(card).findByText('Current password is wrong.');
  expect([descriptionOf(current), next.getAttribute('aria-invalid')]).toEqual([
    'Current password is wrong.',
    null,
  ]);
  expect(valuesOf(fields)).toEqual(['', 'staple horse', 'staple horse']);
  await waitFor(() => expect(document.activeElement).toBe(current));

  await user.type(current, grace.password);
  server.dropNext('/auth/password');
  await submit();

  expect((await within(card).findByRole('alert')).textContent).toBe(UNREACHABLE);
  expect(valuesOf(fields)).toEqual([grace.password, 'staple horse', 'staple horse']);

  // the region is there, empty, before its text, which is what makes screen readers announce it
  const status = within(card).getByRole('status');
  expect(status.textContent).toBe('');
  const release = server.holdNext('/auth/password');
  await submit();
  await within(card).findByRole('button', { name: 'Changing…' });
  // the fields are held by their fieldset, which is what disables them in a browser
  expect(current.closest('fieldset')?.disabled).toBe(true);
  release();

  await waitFor(() =>
    expect(status.textContent).toBe(
      'Password changed. Your other signed-in browsers were signed out.',
    ),
  );
  await waitFor(() => expect(document.activeElement).toBe(current));
  expect([valuesOf(fields), server.requests.at(-1)?.body]).toEqual([
    ['', '', ''],
    { currentPassword: grace.password, newPassword: 'staple horse' },
  ]);
  expect(client.getMutationCache().getAll()).toEqual([]);

  await user.type(next, 'x');
  expect(status.textContent).toBe('');
});

// Bug: the avatar opens no menu from the keyboard, the cursor not on the first item, the arrows not moving or wrapping, Escape or Tab stranding focus on the page (Tab out of the menu's portal leaves the page), Account settings going nowhere, or Sign out from the menu not signing out or not saying it is under way. Tier: Medium (the account menu user flow).
test('the account menu opens from the avatar, moves with the arrows, closes on Escape, and goes to settings or signs out', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace], grace.email);
  const { app, router } = renderAuthApp(server.transport, '/hub');
  render(app);

  const avatar = await screen.findByRole('button', { name: /Account menu, Grace Hopper$/ });
  expect([avatar.getAttribute('aria-haspopup'), avatar.getAttribute('aria-expanded')]).toEqual([
    'menu',
    'false',
  ]);

  avatar.focus();
  await user.keyboard('{Enter}');
  const menu = await screen.findByRole('menu', { name: 'Account' });
  expect(avatar.getAttribute('aria-expanded')).toBe('true');
  expect(avatar.getAttribute('aria-controls')).toBe(menu.id);
  expect(screen.getByText('grace@example.com')).toBeTruthy();
  const settings = within(menu).getByRole('menuitem', { name: 'Account settings' });
  const signOut = within(menu).getByRole('menuitem', { name: 'Sign out' });
  await waitFor(() => expect(document.activeElement).toBe(settings));

  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(signOut);
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(settings);
  await user.keyboard('{ArrowUp}');
  expect(document.activeElement).toBe(signOut);

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(document.activeElement).toBe(avatar);

  await user.keyboard('{Enter}');
  await screen.findByRole('menu', { name: 'Account' });
  await user.keyboard('{Tab}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(document.activeElement).toBe(avatar);

  await user.click(avatar);
  await user.click(await screen.findByRole('menuitem', { name: 'Account settings' }));
  await screen.findByRole('region', { name: 'Password' });
  expect(router.state.location.pathname).toBe('/settings/account');
  expect(screen.queryByRole('menu')).toBeNull();

  await user.click(screen.getByRole('button', { name: /Account menu, Grace Hopper$/ }));
  const release = server.holdNext('/auth/logout');
  await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
  await screen.findByRole('menuitem', { name: 'Signing out…' });
  release();

  await screen.findByRole('heading', { name: 'Sign in to the hub' });
});
