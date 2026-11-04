import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

// Bug: the header hides which account the next turn runs on or why, a pin sends the wrong id, the
// picker never says a switch waits for the next turn, the list tags a session on the default (or
// misses one that is not), or a pushed row that moves the account leaves the header and the tag
// stale. Tier: Medium (the session account flow).
test("the header shows the session's account and pins it, and the list tags it while it is off the default", async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const picker = await screen.findByRole('button', {
    name: 'Account: Claude, the default. Change it',
  });
  const list = screen.getByRole('listbox', { name: 'Sessions' });
  const row = within(list).getByRole('option', { name: /Wire session sockets/ });
  expect(within(row).queryByText('Claude · Work')).toBeNull();

  await user.click(picker);
  const menu = screen.getByRole('menu', { name: 'Run this session on' });
  expect(within(menu).getByText(/Applies from the next turn/)).toBeDefined();
  expect(within(menu).getByRole('menuitem', { name: /Follow project/ })).toBeDefined();
  await user.click(within(menu).getByRole('menuitem', { name: /Claude · Work/ }));

  await screen.findByRole('button', { name: 'Account: Claude · Work, pinned. Change it' });
  const pins = (): Array<unknown> =>
    server.requests
      .filter((request) => request.path === `/sessions/${rootId}/account`)
      .map((request) => request.body);
  expect(pins()).toEqual([{ accountId: 2 }]);
  expect(within(row).getByText('Claude · Work')).toBeDefined();

  // the owner moves it back elsewhere: the pushed row is the truth for header and tag alike
  await server.socket.open();
  await server.socket.push({ type: 'rowUpdated', kind: 'session', row: sessionEntry(rootId) });
  expect(
    screen.getByRole('button', { name: 'Account: Claude, the default. Change it' }),
  ).toBeDefined();
  expect(within(row).queryByText('Claude · Work')).toBeNull();
});

// Bug: Follow project sends an account id instead of null, or a session pinned to an account with no
// token shows no warning that its next turn fails. Tier: Medium (the pin's two calls a caller
// handles differently).
test('Follow project sends null, and a pin to an account with no token says the next turn fails', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const pins = (): Array<unknown> =>
    server.requests
      .filter((request) => request.path === `/sessions/${rootId}/account`)
      .map((request) => request.body);
  const choose = async (header: string, item: RegExp): Promise<void> => {
    await user.click(await screen.findByRole('button', { name: header }));
    await user.click(
      within(screen.getByRole('menu', { name: 'Run this session on' })).getByRole('menuitem', {
        name: item,
      }),
    );
  };

  await choose('Account: Claude, the default. Change it', /Claude · Work/);
  // Work's last Test was refused: the header says the next turn may fail
  expect(
    await screen.findByText(
      /Claude · Work’s last Test was refused, so this session’s next turn may fail/,
    ),
  ).toBeDefined();
  await choose('Account: Claude · Work, pinned. Change it', /Follow project/);
  await screen.findByRole('button', { name: 'Account: Claude, the default. Change it' });
  expect(pins()).toEqual([{ accountId: 2 }, { accountId: null }]);

  await choose('Account: Claude, the default. Change it', /Claude · Spare/);
  expect(
    await screen.findByText(/Claude · Spare has no token, so this session’s next turn fails/),
  ).toBeDefined();
  expect(pins()[2]).toEqual({ accountId: 3 });
});

// Bug: a pin on its way is invisible to a screen reader (the chip's name does not change), and a
// pin the hub refuses shows nothing readable or never clears. Tier: Medium (the pin's two states a
// caller handles differently).
test('a pin on its way is named in the chip, and a refused pin says why until dismissed', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const pick = async (item: RegExp): Promise<void> => {
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    await user.click(
      within(screen.getByRole('menu', { name: 'Run this session on' })).getByRole('menuitem', {
        name: item,
      }),
    );
  };

  const release = server.holdPin();
  await pick(/Claude · Work/);
  expect(
    await screen.findByRole('button', { name: 'Account: switching from Claude. Change it' }),
  ).toBeDefined();
  release();
  await screen.findByRole('button', { name: 'Account: Claude · Work, pinned. Change it' });

  server.refuseNextPin('Account 2 is not yours');
  await pick(/Claude · Spare/);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Could not switch the account: Account 2 is not yours');
  await user.click(within(alert).getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('alert')).toBeNull();
});
