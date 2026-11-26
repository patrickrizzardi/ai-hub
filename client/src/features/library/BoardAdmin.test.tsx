import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { afterEach, expect, test } from 'bun:test';

import { fakeServer, LibraryHarness } from './testServer';

afterEach(cleanup);

const lastRequest = (
  requests: ReturnType<typeof fakeServer>['requests'],
  method: string,
  path: string,
): unknown =>
  requests.filter((request) => request.method === method && request.path === path).at(-1)?.body;

// Bug: the board admin switch is not part of the agent's draft, so toggling it leaves Save off or the save drops it, or the Tools tab does not show the tools it holds. Tier: Medium (user flow).
test('the board admin switch starts off, marks the draft dirty, locks its tools on and saves', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(
    <LibraryHarness transport={server.transport} entry="/library?section=agents&id=2&tab=board" />,
  );

  const admin = await screen.findByRole('switch', { name: 'Board admin' });
  expect(admin.getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  // the explain text is the switch's accessible description
  expect(admin.getAttribute('aria-describedby')).toBe(
    screen.getByText(/It still cannot start another agent's card/).id,
  );
  await user.click(admin);
  expect(admin.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText(/It still cannot start another agent's card/)).toBeDefined();
  // the tools it holds show ticked and locked on the Tools tab before anything is saved
  await user.click(screen.getByRole('tab', { name: /Tools/ }));
  const update = screen.getByRole('checkbox', { name: /Board Update Task/ });
  expect(update.getAttribute('aria-checked')).toBe('true');
  expect(update.hasAttribute('disabled')).toBe(true);
  await user.hover(update);
  expect((await screen.findByRole('tooltip')).textContent).toContain(
    "Ticked by this agent's board admin switch on the Board tab",
  );
  expect(screen.getByRole('checkbox', { name: /Board Read Task/ }).hasAttribute('disabled')).toBe(
    true,
  );
  expect(
    screen.getByRole('checkbox', { name: /Board Move Task/ }).getAttribute('aria-checked'),
  ).toBe('false');
  await user.click(screen.getByRole('tab', { name: /Board/ }));
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(lastRequest(server.requests, 'PUT', '/agents/2')).toBeDefined());
  expect(lastRequest(server.requests, 'PUT', '/agents/2')).toMatchObject({ boardAdmin: true });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  expect(screen.getByRole('switch', { name: 'Board admin' }).getAttribute('aria-checked')).toBe(
    'true',
  );
});
