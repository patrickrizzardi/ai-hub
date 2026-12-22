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

// Bug: Max turns is missing from the page or accepts a number outside 1 to 200 without the hub's reason, or its refusal closes the editor. Tier: Medium (a user flow with a refusal).
test('Max turns shows its default 50 and a number out of range is refused at the field with the hub reason', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSettingsServer();
  render(<SettingsHarness transport={server.transport} />);

  const row = await screen.findByRole('row', { name: 'Max turns' });
  const { inForce, source } = cellsOf(row);
  expect(within(inForce).getByText('50')).toBeDefined();
  expect(within(source).getByText('Default')).toBeDefined();

  await user.click(within(row).getByRole('button', { name: 'Edit Max turns' }));
  expect(within(row).getByText('Allowed 1 to 200')).toBeDefined();
  const field = within(row).getByRole('textbox', { name: 'Stop after' });
  await user.clear(field);
  await user.type(field, '250');
  await user.click(within(row).getByRole('button', { name: 'Save' }));

  const reason = await within(row).findByRole('alert');
  expect(reason.textContent).toBe('Must be a whole number from 1 to 200');
  expect((field as HTMLInputElement).value).toBe('250');
  expect(within(inForce).getByText('50')).toBeDefined();

  await user.clear(field);
  await user.type(field, '80');
  await user.click(within(row).getByRole('button', { name: 'Save' }));
  await within(source).findByText('Stored');
  expect(server.requests.at(-1)?.body).toEqual({ maxTurns: 80 });
  expect(within(inForce).getByText('80')).toBeDefined();
});

// Bug: the refusal toggle saves on a click of On without Save, saves the wrong boolean, or the page counts omit it. Tier: Medium (a user flow that sets a hub-wide rule).
test('the refuse-workers row is Off by default, picking On changes nothing until Save, and Save sends true', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSettingsServer();
  render(<SettingsHarness transport={server.transport} />);

  const label = 'Refuse continuing workers past the context limit';
  const row = await screen.findByRole('row', { name: label });
  const { inForce, source } = cellsOf(row);
  expect(within(inForce).getByText('Off')).toBeDefined();
  expect(within(source).getByText('Default')).toBeDefined();
  // the page's counts include the toggle: 13 settings, all default
  expect(screen.getByRole('status').textContent).toBe('0 stored · 13 default');

  await user.click(within(row).getByRole('button', { name: `Edit ${label}` }));
  await user.click(within(row).getByRole('radio', { name: 'On' }));
  expect(within(row).getByText('stored here once saved', { exact: false })).toBeDefined();
  expect(screen.getByText('1 edit not saved')).toBeDefined();
  expect(within(inForce).getByText('Off')).toBeDefined();
  expect(server.requests.some((request) => request.method === 'PATCH')).toBe(false);

  await user.click(within(row).getByRole('button', { name: 'Save' }));
  await within(source).findByText('Stored');
  expect(server.requests.at(-1)?.body).toEqual({ refuseContextLimitWorkers: true });
  expect(within(inForce).getByText('On')).toBeDefined();
  expect(screen.getByRole('status').textContent).toBe('1 stored · 12 default');

  await user.click(within(row).getByRole('button', { name: `Use default for ${label}` }));
  await within(source).findByText('Default');
  expect(server.requests.at(-1)?.body).toEqual({ refuseContextLimitWorkers: null });
});

test('Medium: the Nudge at list is edited one size at a time (a size lost or sent as text, a repeated size refused with no reason, no way to turn reminders off),  a repeated size is refused with the hub reason, and an empty list turns reminders off', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeSettingsServer();
  render(<SettingsHarness transport={server.transport} />);

  expect(
    await screen.findByText(
      "As an agent's conversation grows, it starts forgetting details. The hub reminds the agent to hand its work to a fresh copy of itself, which starts clean. Each reminder is sent once per session.",
    ),
  ).toBeDefined();
  expect(screen.getByText(/reminders go out at/).textContent).toBe(
    'With these settings, reminders go out at 300k, 500k, 600k, 700k, 800k… tokens.',
  );
  const row = screen.getByRole('row', { name: 'Nudge at' });
  const { inForce, source } = cellsOf(row);
  expect(within(inForce).getByText('300k, 500k')).toBeDefined();

  await user.click(within(row).getByRole('button', { name: 'Edit Nudge at' }));
  await user.click(within(row).getByRole('button', { name: 'Add size' }));
  await user.type(within(row).getByRole('textbox', { name: 'Size 3' }), '500000');
  await user.click(within(row).getByRole('button', { name: 'Save' }));
  const reason = await within(row).findByRole('alert');
  expect(reason.textContent).toBe('500,000 is listed twice');
  expect(within(inForce).getByText('300k, 500k')).toBeDefined();

  const third = within(row).getByRole('textbox', { name: 'Size 3' });
  await user.clear(third);
  await user.type(third, '1.5M');
  expect(
    within(row).getByText('With this: type each size as a whole number, like 300000 or 300k'),
  ).toBeDefined();
  await user.clear(third);
  await user.type(third, '400k');
  expect(within(row).getByText('With this: 300k, 400k, 500k, 600k, 700k, 800k…')).toBeDefined();
  await user.click(within(row).getByRole('button', { name: 'Save' }));
  await within(source).findByText('Stored');
  expect(server.requests.at(-1)?.body).toEqual({ contextNudgeLevels: [300_000, 500_000, 400_000] });
  expect(within(inForce).getByText('300k, 400k, 500k')).toBeDefined();

  await user.click(within(row).getByRole('button', { name: 'Edit Nudge at' }));
  for (const position of [3, 2, 1]) {
    await user.click(within(row).getByRole('button', { name: `Remove size ${position}` }));
  }
  expect(within(row).getByText(/reminders are off/)).toBeDefined();
  await user.click(within(row).getByRole('button', { name: 'Save' }));
  await within(inForce).findByText('Off');
  expect(server.requests.at(-1)?.body).toEqual({ contextNudgeLevels: [] });
  expect(screen.getByText('Reminders are off.')).toBeDefined();
  expect(screen.queryByText(/reminders go out at/)).toBeNull();
});
