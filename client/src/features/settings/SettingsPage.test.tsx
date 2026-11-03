import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeSettingsServer, SettingsHarness } from './testServer';

afterEach(cleanup);

const gets = (server: ReturnType<typeof fakeSettingsServer>): number =>
  server.requests.filter((request) => request.method === 'GET').length;

/** The row's In force and Source cells, which the editor strip under it never changes. */
const cellsOf = (row: HTMLElement): { inForce: HTMLElement; source: HTMLElement } => {
  const [, inForce, source] = within(row).getAllByRole('cell');
  if (inForce === undefined || source === undefined) {
    throw new Error('The row has no In force and Source cells');
  }
  return { inForce, source };
};

// Bug: a save sends every setting instead of the one edited (overwriting the others), or the row shows the new value before Save or keeps the old value and source after it until a reload, or Use default does not send null so the stored value stays. Tier: Medium (the one user flow of the settings page).
test('an edit changes nothing until Save, then saves only that setting with no refetch, and Use default clears it', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSettingsServer();
  render(<SettingsHarness transport={server.transport} />);

  const row = await screen.findByRole('row', { name: 'Running sessions at once' });
  const { inForce, source } = cellsOf(row);
  expect(within(inForce).getByText('8')).toBeDefined();
  expect(within(source).getByText('Default')).toBeDefined();
  // a Default row offers Edit only: there is no stored value to clear
  expect(within(row).queryByRole('button', { name: /^Use default/ })).toBeNull();

  await user.click(within(row).getByRole('button', { name: 'Edit Running sessions at once' }));
  const field = within(row).getByRole('textbox', { name: 'New value' });
  await user.clear(field);
  await user.type(field, '12');
  expect(within(row).getByText('Allowed 1 to 100')).toBeDefined();
  expect(screen.getByText('1 edit not saved')).toBeDefined();
  // typed but not saved: the old value is still the one in force, and nothing was sent
  expect(within(inForce).getByText('8')).toBeDefined();
  expect(server.requests.some((request) => request.method === 'PATCH')).toBe(false);

  await user.click(within(row).getByRole('button', { name: 'Save' }));
  await within(source).findByText('Stored');
  expect(server.requests.at(-1)).toEqual({
    method: 'PATCH',
    path: '/settings',
    body: { maxRunningSessions: 12 },
  });
  expect(within(inForce).getByText('12')).toBeDefined();
  expect(within(row).queryByRole('textbox')).toBeNull();
  expect(screen.queryByText(/not saved/)).toBeNull();

  await user.click(
    within(row).getByRole('button', { name: 'Use default for Running sessions at once' }),
  );
  await within(source).findByText('Default');
  expect(server.requests.at(-1)?.body).toEqual({ maxRunningSessions: null });
  expect(within(inForce).getByText('8')).toBeDefined();
  expect(gets(server)).toBe(1);
});

// Bug: a value the hub refuses (out of bounds) shows no reason, or the editor closes or snaps back so the owner cannot see or fix what they typed, or the row already shows the refused value as in force. Tier: Medium (the one refusal a caller handles differently).
test("a refused value shows the hub's reason at the field, keeps what was typed and leaves the old value in force", async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSettingsServer();
  render(<SettingsHarness transport={server.transport} />);

  const row = await screen.findByRole('row', { name: 'Running sessions at once' });
  const { inForce, source } = cellsOf(row);
  await user.click(within(row).getByRole('button', { name: 'Edit Running sessions at once' }));
  const field = within(row).getByRole('textbox', { name: 'New value' });
  await user.clear(field);
  await user.type(field, '500');
  await user.click(within(row).getByRole('button', { name: 'Save' }));

  const reason = await within(row).findByRole('alert');
  expect(reason.textContent).toBe('Must be a whole number from 1 to 100');
  expect((field as HTMLInputElement).value).toBe('500');
  expect(within(inForce).getByText('8')).toBeDefined();
  expect(within(source).getByText('Default')).toBeDefined();
  expect(screen.getByText('1 edit not saved')).toBeDefined();
  // still open, so the owner can fix the number or cancel
  expect(within(row).getByRole('button', { name: 'Save' })).toBeDefined();
  expect(within(row).getByRole('button', { name: 'Cancel' })).toBeDefined();
});
