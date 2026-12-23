import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { fakeServer, LibraryHarness } from '../testServer';

afterEach(cleanup);

test('Medium: the bar totals more than the headline when deferred tools are counted in it', async () => {
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  const items = await screen.findByRole('list', { name: 'Prompt budget items' });
  const bar = screen.getByRole('img', { name: /^Prompt budget:/ });
  expect(bar.getAttribute('aria-label')).toBe(
    'Prompt budget: Tools 900, Claude Code system line 28, Agent definition 400, Environment 300',
  );
  expect(within(items).getByRole('button', { name: /^Hub tools/ }).textContent).toContain(
    'On demand',
  );
  expect(
    within(items).getByRole('button', { name: /^Agent definition/ }).textContent,
  ).not.toContain('On demand');
});
