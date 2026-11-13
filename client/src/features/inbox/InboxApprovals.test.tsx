import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { approvedLesson, waitingCard } from './testCards';
import { agentUpdate, fakeInboxServer, InboxHarness } from './testServer';

afterEach(cleanup);

// Bug: a card blocked on the owner never reaches the Inbox, or rejecting it sends no note (the agent
// is told nothing) or a bare rejection, or answering it disturbs the library change listed beside
// it, which must stay decidable. Tier: Medium (the Inbox's Approvals flow, beside the live
// library-change flow). Lessons are not the Inbox's: an approved lesson the hub holds shows no row and no
// filter chip (the Lessons page has every owner move), so the count and the list stay the two items.
test('the owner rejects a waiting card with a note while a library change stays listed and decidable', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([agentUpdate()], [waitingCard()], [approvedLesson()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  expect(within(waiting).getAllByRole('option')).toHaveLength(2);
  expect(within(waiting).queryByRole('option', { name: /Tests over the 1 s limit/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Lessons/ })).toBeNull();
  expect(await screen.findByRole('link', { name: 'Inbox, 2 waiting' })).toBeDefined();

  // the card shows the agent's question; rejecting asks why and sends the owner's note
  await user.click(
    within(waiting).getByRole('option', { name: /Replace the GPU fan.*Chief of Staff/ }),
  );
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByText(/Order the quiet fan/)).toBeDefined();
  // the name shown is the blocker, not the card's assignee
  expect(within(detail).getByText('Request from Chief of Staff')).toBeDefined();
  expect(within(detail).queryByText(/Fan Buyer/)).toBeNull();
  await user.click(within(detail).getByRole('button', { name: 'Reject' }));
  await user.click(within(detail).getByLabelText('Why? The agent reads this'));
  await user.paste('Take the Arctic one.');
  await user.click(within(detail).getByRole('button', { name: 'Send rejection' }));
  expect(await within(detail).findByText('Rejection sent.')).toBeDefined();
  expect(server.posted('/tasks/6/move')).toEqual({
    version: 4,
    to: 'inProgress',
    decision: 'rejected',
    reason: 'Take the Arctic one.',
  });
  expect(within(detail).getByText('Take the Arctic one.')).toBeDefined();
  expect(screen.getByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();
  const decided = screen.getByRole('listbox', { name: 'Decided' });
  expect(
    within(decided).getByRole('option', { name: /Replace the GPU fan.*Rejected/ }),
  ).toBeDefined();

  // the library change is still listed, opens, and approves as before
  await user.click(
    within(screen.getByRole('listbox', { name: 'Waiting on you' })).getByRole('option', {
      name: /agent Doc Reviewer/,
    }),
  );
  await user.click(await within(detail).findByRole('button', { name: 'Approve' }));
  expect(await within(detail).findByText('Agent Doc Reviewer is updated.')).toBeDefined();
});

// Bug: an approval is sent from a card the agent changed since the owner opened it and the owner is
// never told, or a refused one (an open dependency) shows no reason, or the fresh card is not swapped
// in so the owner decides on the old question; a card that starts waiting while the page is open
// never appears; or an agent's markdown request shows as one wall of text with its raw `**` marks.
// Tier: Medium (the Inbox's Approvals error states and live updates).
test('a refused approval shows its message and the fresh card, and a card that starts waiting appears', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [waitingCard()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /Replace the GPU fan/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  await within(detail).findByText(/Order the quiet fan/);

  // the card's links: https opens in a new tab, a repo path is text with a copy button
  const web = within(detail).getByRole('link', { name: 'https://example.com/arctic-p12' });
  expect(web.getAttribute('target')).toBe('_blank');
  expect(within(detail).getByText('quotes/quiet-fan.pdf').closest('a')).toBeNull();
  expect(within(detail).getByRole('button', { name: 'Copy quotes/quiet-fan.pdf' })).toBeDefined();
  expect(
    within(detail).getByRole('link', { name: 'Open the card on the board' }).getAttribute('href'),
  ).toBe('/board?card=6');

  // a rejection needs its note: nothing is sent without one
  await user.click(within(detail).getByRole('button', { name: 'Reject' }));
  await user.click(within(detail).getByRole('button', { name: 'Send rejection' }));
  expect((await within(detail).findByRole('alert')).textContent).toContain('Write why first');
  expect(server.posted('/tasks/6/move')).toBeUndefined();
  await user.click(within(detail).getByRole('button', { name: 'Cancel' }));

  // the agent rewrote its question and the hub holds version 5; the page has not heard
  server.cards.set(
    6,
    waitingCard({
      version: 5,
      blockedReason: '**The quiet fan is out.**\n\n- the Arctic is $19\n- it ships Friday',
    }),
  );
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect((await within(detail).findByRole('alert')).textContent).toContain(
    'changed since you opened',
  );
  expect(await within(detail).findByText(/the Arctic is \$19/)).toBeDefined();
  // the request reads as markdown: a list of two, and no raw marks
  expect(within(detail).getAllByRole('listitem')).toHaveLength(2);
  expect(within(detail).getByText('The quiet fan is out.').tagName).toBe('STRONG');
  expect(detail.textContent).not.toContain('**');

  // approving again sends the version just read
  server.refuseMove.set(6, 'Card 3 is still open.');
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect((await within(detail).findByRole('alert')).textContent).toContain('Card 3 is still open.');
  server.refuseMove.delete(6);
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect(await within(detail).findByText('Approved.')).toBeDefined();
  expect(server.posted('/tasks/6/move')).toEqual({
    version: 5,
    to: 'inProgress',
    decision: 'approved',
  });

  // a card that starts waiting arrives over the socket, with no read of the list
  const reads = server.waitingReads();
  const arrived = waitingCard({ id: 9, title: 'Rotate the signing key', version: 1 });
  await server.push({ type: 'rowUpdated', kind: 'task', row: arrived });
  await waitFor(() =>
    expect(
      within(screen.getByRole('listbox', { name: 'Waiting on you' })).getByRole('option', {
        name: /Rotate the signing key/,
      }),
    ).toBeDefined(),
  );
  expect(server.waitingReads()).toBe(reads);
});
