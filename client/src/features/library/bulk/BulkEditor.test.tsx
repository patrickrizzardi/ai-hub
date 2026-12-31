import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { afterEach, expect, test } from 'bun:test';

import { fakeServer, LibraryHarness } from '../testServer';

afterEach(cleanup);

test('Low: a one-agent bulk edit reads "1 agents" in the title and the staged footer', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents" />);

  await user.click(await screen.findByRole('button', { name: 'Select' }));
  await user.click(screen.getByRole('option', { name: /executor/ }));
  await screen.findByRole('heading', { name: 'Editing 1 agent' });
  await user.click(screen.getByRole('radio', { name: 'sonnet' }));

  expect(screen.getByText('1 change staged across 1 agent')).toBeDefined();
});
