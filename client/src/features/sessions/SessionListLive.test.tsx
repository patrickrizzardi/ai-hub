import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

// Bug: a session idle itself, whose hand-off successor (a dispatched agent no top-level list holds) is mid-run, showed a still grey dot and sorted below an idle session that ran more recently, though the Agents panel said "Working". Tier: Medium (the list's live dot and Running order, as the owner sees them).
test('a session whose dispatched agent is running shows the live dot and sorts above a newer idle one', async () => {
  const server = fakeSessionsServer(
    {},
    {
      others: [
        sessionEntry('55555555-5555-4555-8555-555555555555', {
          title: 'Tidy the changelog',
          state: 'idle',
          lastOutcome: 'finished',
          lastRunAt: '2026-10-30T12:30:00.000Z',
        }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry={`/sessions?id=${rootId}`} />);
  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  await within(list).findByRole('option', { name: /Tidy the changelog/ });

  // the root's own run ends; the agent under it (a hand-off successor in the real hub) goes on
  await server.socket.open();
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(rootId, {
      state: 'idle',
      lastOutcome: 'finished',
      agentsRunning: 1,
      active: true,
    }),
  });

  const rootRow = within(list).getByRole('option', { name: /Wire session sockets/ });
  expect(within(rootRow).getByRole('img', { name: 'agents under it are running' })).toBeDefined();
  const rowTexts = within(list)
    .getAllByRole('option')
    .map((row) => row.textContent);
  expect(rowTexts.findIndex((text) => text.includes('Wire session sockets'))).toBe(0);
});
