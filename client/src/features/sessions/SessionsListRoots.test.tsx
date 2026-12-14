import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

// Bug: the top-bar Sessions list shows a sub-agent as a top-level row (here a dispatched session
// whose dispatcher was handed off and retired), and its chips count it. All counts the root and the
// receiver; the recon agent under the root is dispatched too. Tier: Medium (what the
// owner's own list holds is the page's core promise).
test('the list holds only the sessions nobody dispatched, even when the dispatcher is retired', async () => {
  const retiredLead = '00000000-0000-4000-8000-0000000000a1';
  const dispatchedChild = '00000000-0000-4000-8000-0000000000a2';
  const server = fakeSessionsServer(
    {},
    {
      topLevelAnswersEvery: true,
      others: [
        sessionEntry(retiredLead, { title: 'Plan the dungeon', retired: true }),
        sessionEntry(dispatchedChild, {
          title: 'Card #838 design the dungeon',
          parentSessionId: retiredLead,
        }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  const user = userEvent.setup();
  expect(within(list).getByRole('option', { name: /Wire session sockets/ })).toBeDefined();
  expect(within(list).queryByText(/Card #838/)).toBeNull();
  expect(screen.getByRole('button', { name: /^All/ }).textContent).toBe('All2');
  expect(screen.getByRole('button', { name: /^Retired/ }).textContent).toContain('1');

  await user.click(screen.getByRole('button', { name: /^Retired/ }));
  expect(within(list).getByRole('option', { name: /Plan the dungeon/ })).toBeDefined();
  expect(within(list).queryByText(/Card #838/)).toBeNull();
});

// Chief 2026-12-14: observer chats are listed in the Agents section only, never in the session list.
test('an observer session is no row of the list, under any filter', async () => {
  const observerId = '00000000-0000-4000-8000-0000000000b1';
  const server = fakeSessionsServer(
    {},
    {
      topLevelAnswersEvery: true,
      others: [
        sessionEntry(observerId, {
          title: 'Product Manager observer',
          mode: 'observe',
          observes: rootId,
        }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  const user = userEvent.setup();
  expect(within(list).getByRole('option', { name: /Wire session sockets/ })).toBeDefined();
  expect(screen.getByRole('button', { name: /^All/ }).textContent).toBe('All2');
  for (const chip of [/^All/, /^Live/, /^Idle/, /^Retired/]) {
    await user.click(screen.getByRole('button', { name: chip }));
    expect(within(list).queryByText(/Product Manager observer/)).toBeNull();
  }
});
