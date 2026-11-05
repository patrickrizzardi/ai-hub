import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { approvedLesson } from './testCards';
import { fakeInboxServer, InboxHarness } from './testServer';

afterEach(cleanup);

// Bug: an approved lesson never reaches the Inbox (or a pushed one is dropped by the socket's
// schema check), Dismiss sends no reason or the wrong version, the Dismiss button works with a blank
// reason, or a dismissed lesson does not land in Decided with its reason. Tier: Medium (the Inbox's
// Lessons flow).
test('the owner reads an approved lesson and dismisses it with a reason, and a pushed lesson arrives', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [], [approvedLesson()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  // the row names its agent once the library has loaded, which can land after the list does
  const row = await within(waiting).findByRole('option', {
    name: /executor.*Tests over the 1 s limit/,
  });
  expect(
    within(row).getByText('planning question · Ask: is a slow test fixed by less setup?'),
  ).toBeDefined();
  expect(await screen.findByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();
  expect(screen.getByRole('button', { name: /Lessons/ })).toBeDefined();

  // the lesson opens by itself: its parts, and where it came from as plain text
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByText(/from plan P-4 Planning foundation/)).toBeDefined();
  expect(within(detail).getByText(/Approved by/).textContent).toContain('planner');
  for (const part of ['Cause', 'Applies when', 'Change to make', 'Done when', 'Cost']) {
    expect(within(detail).getByRole('heading', { name: part })).toBeDefined();
  }
  expect(within(detail).queryByRole('link', { name: /P-4/ })).toBeNull();

  // dismissing asks why, and is off until the reason has a word in it
  await user.click(within(detail).getByRole('button', { name: 'Dismiss' }));
  const send = within(detail).getByRole('button', { name: 'Dismiss lesson' });
  expect(send.hasAttribute('disabled')).toBe(true);
  await user.click(within(detail).getByLabelText('Why? The reason is kept with the lesson'));
  await user.paste('   ');
  expect(send.hasAttribute('disabled')).toBe(true);
  await user.paste(' The limit is already in the rule. ');
  await user.click(send);

  expect(await within(detail).findByText('Dismissed.')).toBeDefined();
  expect(server.patched('/lessons/21')).toEqual({
    status: 'archived',
    reason: 'The limit is already in the rule.',
    version: 2,
  });
  expect(within(detail).getByText('The limit is already in the rule.')).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Dismiss' })).toBeNull();
  const decided = screen.getByRole('listbox', { name: 'Decided' });
  expect(
    within(decided).getByRole('option', { name: /Tests over the 1 s limit.*Dismissed/ }),
  ).toBeDefined();
  // the owner's own write is swapped in: the lists were read once each
  expect(server.reads('/lessons?status=approved')).toBe(1);

  // a lesson an agent approves later arrives over the socket
  await server.push({
    type: 'rowUpdated',
    kind: 'lesson',
    row: approvedLesson({ id: 22, class: 'Landings leave the hub on old server code', version: 1 }),
  });
  await waitFor(() =>
    expect(
      within(screen.getByRole('listbox', { name: 'Waiting on you' })).getByRole('option', {
        name: /Landings leave the hub on old server code/,
      }),
    ).toBeDefined(),
  );
});

// Bug: the owner dismisses a lesson that changed since they opened it and is never told, the stale
// version is sent again, or the current lesson is not swapped in so they judge the old text. Tier:
// Medium (the Inbox's Lessons error states).
test('a stale dismissal shows the notice and the current lesson, keeps the reason, and the retry carries the new version', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [], [approvedLesson()]);
  render(<InboxHarness transport={server.transport} />);

  const detail = screen.getByRole('region', { name: 'Selected item' });
  await within(detail).findByText(/The executor reached for a timeout/);
  await user.click(within(detail).getByRole('button', { name: 'Dismiss' }));
  await user.click(within(detail).getByLabelText('Why? The reason is kept with the lesson'));
  await user.paste('Covered by the rule.');

  // an agent edited the lesson meanwhile; the page has not heard
  server.lessons.set(21, approvedLesson({ version: 3, cause: 'The rewritten cause.' }));
  await user.click(within(detail).getByRole('button', { name: 'Dismiss lesson' }));
  expect((await within(detail).findByRole('note')).textContent).toContain(
    'This lesson changed since you opened it. Showing the current version.',
  );
  expect(within(detail).getByText('The rewritten cause.')).toBeDefined();
  expect(within(detail).getByText('Stale')).toBeDefined();
  expect(screen.queryByRole('listbox', { name: 'Decided' })).toBeNull();

  // the reason is still there, and sending again carries the version just read
  const kept = within(detail).getByLabelText<HTMLTextAreaElement>(
    'Why? The reason is kept with the lesson',
  );
  expect(kept.value).toBe('Covered by the rule.');
  await user.click(within(detail).getByRole('button', { name: 'Dismiss lesson' }));
  expect(await within(detail).findByText('Dismissed.')).toBeDefined();
  expect(server.patched('/lessons/21')).toEqual({
    status: 'archived',
    reason: 'Covered by the rule.',
    version: 3,
  });
});

// Bug: a lesson that left Approved elsewhere (applied from another window) stays in the waiting list
// after a refused dismissal, or vanishes from the screen the owner was reading. Tier: Medium (the
// Inbox's Lessons error states).
test('a dismissal refused because the lesson is no longer approved takes it off the waiting list but keeps it readable', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [], [approvedLesson()]);
  render(<InboxHarness transport={server.transport} />);

  const detail = screen.getByRole('region', { name: 'Selected item' });
  await within(detail).findByText(/The executor reached for a timeout/);
  await user.click(within(detail).getByRole('button', { name: 'Dismiss' }));
  await user.click(within(detail).getByLabelText('Why? The reason is kept with the lesson'));
  await user.paste('Not now.');

  server.lessons.set(
    21,
    approvedLesson({ version: 3, status: 'applied', reviewedByKind: 'owner' }),
  );
  await user.click(within(detail).getByRole('button', { name: 'Dismiss lesson' }));
  expect(await within(detail).findByRole('note')).toBeDefined();
  expect(screen.getByText('Nothing is waiting on you.')).toBeDefined();
  expect(within(detail).getByText(/Tests over the 1 s limit/)).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Dismiss lesson' })).toBeNull();
});
