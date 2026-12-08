import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { afterEach, expect, test } from 'bun:test';

import { meKey } from './api/session';
import { UNREACHABLE } from './logic/refusal';
import { fakeAuthServer, renderAuthApp } from './testServer';

afterEach(cleanup);

const grace = {
  name: 'Grace Hopper',
  email: 'grace@example.com',
  password: 'correct horse',
};

const ada = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'analytical engine',
};

const descriptionOf = (input: HTMLElement): string | null =>
  document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent ?? null;

// Bug: a signed-out visit renders the app (or loops), a refusal that names no field drops the cursor on the page's body, a wrong password names a field, keeps the password, leaves the cursor elsewhere or is not read with the password field, or a right one lands on the front page instead of where the visit was headed. Tier: Medium (the sign-in user flow).
test('a signed-out visit goes to sign-in, a refusal shows in the banner, and the right password returns where it was headed', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace]);
  const { app, router } = renderAuthApp(server.transport, '/library?tab=rules');
  render(app);

  await screen.findByRole('heading', { name: 'Sign in to the hub' });
  expect(screen.queryByText(/Library page/)).toBeNull();
  const email = screen.getByRole('textbox', { name: 'Email' });
  const password = screen.getByLabelText('Password');
  await waitFor(() => expect(document.activeElement).toBe(email));

  await user.type(email, grace.email);
  await user.type(password, 'wrong horse');
  server.dropNext('/auth/login');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  const unreachable = await screen.findByRole('alert');
  expect(unreachable.textContent).toBe(UNREACHABLE);
  await waitFor(() => expect(document.activeElement).toBe(unreachable.parentElement));

  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  await screen.findByText('Email or password is wrong.');
  expect((email as HTMLInputElement).value).toBe(grace.email);
  expect((password as HTMLInputElement).value).toBe('');
  await waitFor(() => expect(document.activeElement).toBe(password));
  expect(descriptionOf(password)).toBe('Email or password is wrong.');
  expect(email.getAttribute('aria-invalid')).toBeNull();

  await user.type(password, grace.password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  await screen.findByText('Library page: fresh');
  expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
    '/library?tab=rules',
  );
  // signed in, the sign-in page is skipped
  await act(async () => router.navigate('/signin'));
  await screen.findByText('Hub page');
});

// Bug: a 400's field messages are swallowed, shown together in one place or under the wrong field, the password hint stays beside its error, or a taken email shows no way to sign in. Tier: Medium (the create-account user flow).
test("create account shows each of the hub's field errors under its field, then the taken email, then lands in the app", async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace]);
  const { app } = renderAuthApp(server.transport, '/signup');
  render(app);

  const name = await screen.findByRole('textbox', { name: 'Name' });
  const email = screen.getByRole('textbox', { name: 'Email' });
  const password = screen.getByLabelText('Password');
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(descriptionOf(password)).toBe('At least 8 characters.');

  await user.type(email, grace.email);
  await user.type(password, 'hub2026');
  await user.click(screen.getByRole('button', { name: 'Create account' }));

  await screen.findByText('Enter your name.');
  expect(name.getAttribute('aria-invalid')).toBe('true');
  expect(descriptionOf(name)).toBe('Enter your name.');
  expect(password.getAttribute('aria-invalid')).toBe('true');
  expect(descriptionOf(password)).toBe('Password must be at least 8 characters.');
  expect(screen.queryByText('At least 8 characters.')).toBeNull();
  expect(email.getAttribute('aria-invalid')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(name));

  await user.type(name, 'Grace Hopper');
  await user.type(password, ' and more');
  await user.click(screen.getByRole('button', { name: 'Create account' }));

  await screen.findByText(/That email already has an account\./);
  expect(email.getAttribute('aria-invalid')).toBe('true');
  expect(descriptionOf(email)).toBe('That email already has an account. Sign in');
  expect(name.getAttribute('aria-invalid')).toBeNull();

  await user.clear(email);
  await user.type(email, 'ada@example.com');
  await user.click(screen.getByRole('button', { name: 'Create account' }));

  await screen.findByText('Hub page');
  expect(server.requests.filter((request) => request.path === '/auth/signup').at(-1)).toEqual({
    method: 'POST',
    path: '/auth/signup',
    body: { name: 'Grace Hopper', email: 'ada@example.com', password: 'hub2026 and more' },
  });
});

// Bug: sign out leaves the last user's data in the cache, a sign-in leaves what was cached before it for the new user or keeps the typed password in the mutation cache, or the next sign-in returns to the Account page the last user signed out from instead of the front page. Tier: Medium (the sign-out and sign-in flows).
test('sign out empties the cache, and signing in as someone else lands on the front page with nothing of before left', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace, ada], grace.email);
  const { app, client, router } = renderAuthApp(server.transport, '/settings/account');
  client.setQueryData(['probe'], { value: 'what the last user saw' });
  render(app);

  await screen.findByText(grace.name);
  expect(screen.getByText(grace.email)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Sign out' }));

  await screen.findByRole('heading', { name: 'Sign in to the hub' });
  expect(server.requests.some((request) => request.path === '/auth/logout')).toBe(true);
  expect(
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey),
  ).toEqual([[...meKey]]);
  expect(client.getQueryData(meKey)).toBeNull();

  client.setQueryData(['probe'], { value: 'cached while signed out' });
  await user.type(screen.getByRole('textbox', { name: 'Email' }), ada.email);
  await user.type(screen.getByLabelText('Password'), ada.password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  await screen.findByText('Hub page');
  expect(router.state.location.pathname).toBe('/hub');
  expect(client.getQueryData(['probe'])).toBeUndefined();
  expect(client.getMutationCache().getAll()).toEqual([]);
});

// Bug: a re-ask of who is signed in that was out before a sign-in (a refetch on focus) lands after it with the stale "nobody" and bounces the user back to sign-in. Tier: Medium (the sign-in flow's one race).
test('a re-ask still out when sign-in succeeds does not overwrite the new answer', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace]);
  const { app, client } = renderAuthApp(server.transport, '/hub');
  render(app);

  await screen.findByRole('heading', { name: 'Sign in to the hub' });
  const release = server.holdNext('/auth/me');
  act(() => {
    client.refetchQueries({ queryKey: meKey }).catch(() => undefined);
  });
  await user.type(screen.getByRole('textbox', { name: 'Email' }), grace.email);
  await user.type(screen.getByLabelText('Password'), grace.password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByText('Hub page');

  await act(async () => {
    release();
    // the held answer lands once its awaits have run
    await Promise.resolve();
  });
  expect(client.getQueryData(meKey)).toEqual({ id: 1, name: grace.name, email: grace.email });
});

// Bug: a re-ask of who is signed in that names another user (a sign-in in another tab) keeps the first user's cached rows and shows their account. Tier: Medium (the error state every page shares).
test('a re-ask that names another user empties the cache and shows the new user', async () => {
  const server = fakeAuthServer([grace, ada], grace.email);
  const { app, client } = renderAuthApp(server.transport, '/settings/account');
  render(app);

  await screen.findByText(grace.name);
  client.setQueryData(['probe'], { value: "grace's rows" });
  server.signInElsewhere(ada.email);
  await act(async () => client.refetchQueries({ queryKey: meKey }));

  await screen.findByText(ada.name);
  expect(screen.queryByText(grace.name)).toBeNull();
  expect(client.getQueryData(['probe'])).toBeUndefined();
});

// Bug: a session that ends while the app is open (a page read answering 401, or the hub closing the socket with 1008) leaves the user in a dead app. Tier: Medium (the error state every page shares).
test('a session that ends under the open app lands on sign-in, from a page read or from the socket', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace], grace.email);
  const { app } = renderAuthApp(server.transport, '/hub');
  render(app);

  await screen.findByText('Hub page');
  server.endSession();
  await user.click(screen.getByRole('link', { name: 'Library' }));
  await screen.findByRole('heading', { name: 'Sign in to the hub' });

  await user.type(screen.getByRole('textbox', { name: 'Email' }), grace.email);
  await user.type(screen.getByLabelText('Password'), grace.password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByText('Library page: fresh');
  const socket = server.sockets.at(-1);

  server.endSession();
  act(() => socket?.closeWith(1008));
  await screen.findByRole('heading', { name: 'Sign in to the hub' });
  expect(screen.queryByText(/Library page/)).toBeNull();
});

// Bug: the hub rate-limiting /auth/me (429) was shown as "Cannot reach the hub", though the hub is up and only throttling. Tier: Medium (the sign-in gate's unreachable state).
test('a rate-limited /auth/me says the hub is busy, not that it cannot be reached, and Try again recovers', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeAuthServer([grace], grace.email);
  server.throttle('/auth/me');
  const { app } = renderAuthApp(server.transport, '/hub');
  render(app);

  await screen.findByText('The hub is busy');
  expect(screen.queryByText('Cannot reach the hub')).toBeNull();

  server.stopThrottling('/auth/me');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Hub page');
});
