import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSessionsServer, rootId, sessionEntry, SessionsHarness } from './testServer';

afterEach(cleanup);

// Bug: with no session picked in the address, the open session was whichever row sorted first, so a
// message to another session re-sorted the list, switched the open conversation under the owner's
// half-typed text, and Send went to the wrong agent. Tier: Medium (which session the owner is in).
test('a re-sort from other sessions getting activity leaves the open session, its draft and Send on it', async () => {
  const user = userEvent.setup();
  const executorId = '44444444-4444-4444-8444-444444444444';
  const reviewerId = '55555555-5555-4555-8555-555555555555';
  const older = '2026-10-30T11:00:00.000Z';
  const server = fakeSessionsServer(
    {},
    {
      others: [
        sessionEntry(executorId, {
          agentId: 1,
          title: 'Tidy the changelog',
          state: 'idle',
          lastOutcome: 'finished',
          lastRunAt: older,
        }),
        sessionEntry(reviewerId, {
          agentId: 2,
          title: 'Review the migration',
          state: 'idle',
          lastOutcome: 'finished',
          lastRunAt: older,
        }),
      ],
    },
  );
  render(<SessionsHarness transport={server.transport} entry="/sessions" />);

  // nothing picked: the page opens on the newest session, the planner's
  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  const list = screen.getByRole('listbox', { name: 'Sessions' });
  await within(list).findByRole('option', { name: /Review the migration/ });
  await server.socket.open();
  await user.type(box, 'half a thought');
  expect(document.activeElement).toBe(box);

  // the executor's and the reviewer's sessions both get activity at once: both sort above the planner's
  await server.socket.pushAll([
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(executorId, {
        agentId: 1,
        title: 'Tidy the changelog',
        lastRunAt: '2026-10-30T13:00:00.000Z',
      }),
    },
    {
      type: 'rowUpdated',
      kind: 'session',
      row: sessionEntry(reviewerId, {
        agentId: 2,
        title: 'Review the migration',
        lastRunAt: '2026-10-30T13:05:00.000Z',
      }),
    },
  ]);
  const rowTitles = within(list)
    .getAllByRole('option')
    .map((row) => row.textContent);
  expect(rowTitles[0]).toContain('Review the migration');
  expect(rowTitles[1]).toContain('Tidy the changelog');

  const stillBox = screen.getByRole('textbox', { name: 'Message planner' });
  expect(stillBox).toBe(box);
  expect((stillBox as HTMLTextAreaElement).value).toBe('half a thought');
  expect(document.activeElement).toBe(stillBox);
  expect(screen.queryByRole('textbox', { name: 'Message conductor' })).toBeNull();

  // B's own draft stays in B: the owner opens the reviewer's chat, types there, and comes back
  await user.click(within(list).getByRole('option', { name: /Review the migration/ }));
  const reviewerBox = await screen.findByRole('textbox', { name: /^Message (?!planner)/ });
  expect((reviewerBox as HTMLTextAreaElement).value).toBe('');
  await user.type(reviewerBox, 'for the reviewer');
  await user.click(within(list).getByRole('option', { name: /Wire session sockets/ }));
  const planBox = await screen.findByRole('textbox', { name: 'Message planner' });
  expect((planBox as HTMLTextAreaElement).value).toBe('half a thought');
  await user.click(planBox);

  await user.keyboard('{Control>}{Enter}{/Control}');
  await server.socket.acked();
  const sends = server.socket.sent.filter((frame) => frame['type'] === 'send');
  expect(sends).toEqual([expect.objectContaining({ sessionId: rootId, text: 'half a thought' })]);
});
