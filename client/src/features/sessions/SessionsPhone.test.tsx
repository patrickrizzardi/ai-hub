import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { BELOW_DESKTOP_QUERY } from '@/lib/useMediaQuery';

import { fakeSessionsServer, SessionsHarness } from './testServer';

const realMatchMedia = globalThis.matchMedia;

beforeEach((): void => {
  globalThis.matchMedia = ((query: string) => ({
    matches: query === BELOW_DESKTOP_QUERY,
    media: query,
    addEventListener: (): undefined => undefined,
    removeEventListener: (): undefined => undefined,
  })) as unknown as typeof globalThis.matchMedia;
});

afterEach((): void => {
  cleanup();
  globalThis.matchMedia = realMatchMedia;
});

test('Medium: on a phone the list and a session take turns, and the session’s Kill and an agent’s Kill stay reachable (bug: below 1024 px the three columns stack in one scrolling page, or the kill controls vanish because the agent rows hide them on a phone)', async () => {
  const user = userEvent.setup();
  const server = fakeSessionsServer();
  render(<SessionsHarness transport={server.transport} entry="/sessions" />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  expect(screen.queryByRole('textbox', { name: 'Message planner' })).toBeNull();

  const [firstRow] = within(list).getAllByRole('option');
  if (firstRow === undefined) {
    throw new Error('the list has no rows');
  }
  await user.click(firstRow);
  await screen.findByRole('textbox', { name: 'Message planner' });
  expect(screen.queryByRole('listbox', { name: 'Sessions' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'More session actions' }));
  const sheet = await screen.findByRole('dialog');
  expect(within(sheet).getByRole('button', { name: 'Kill' })).toBeDefined();
  await user.keyboard('{Escape}');

  await user.click(screen.getByRole('button', { name: /^Agents:/ }));
  const agents = await screen.findByRole('dialog');
  await user.click(await within(agents).findByRole('option', { name: /recon/ }));
  expect(await within(agents).findByRole('button', { name: 'Kill' })).toBeDefined();
  expect(within(agents).getByRole('button', { name: 'Stop' })).toBeDefined();
  await user.keyboard('{Escape}');

  await user.click(screen.getByRole('button', { name: 'Back to sessions' }));
  expect(await screen.findByRole('listbox', { name: 'Sessions' })).toBeDefined();
});
