import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { conflictTask } from './testCards';
import { fakeInboxServer, InboxHarness } from './testServer';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

test('Low: Inline picked on a diff is forgotten on reload, so Chief picks it again every time', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [conflictTask()]);
  server.ruleSync.conflicts.set(901, {
    taskId: 901,
    projectId: 3,
    path: '.claude/rules/branching.md',
    fileText: '# Branching\nCut from main.\n',
    hubText: '# Branching\nCut from develop.\n',
  });
  const firstVisit = render(<InboxHarness transport={server.transport} />);
  const detail = await screen.findByRole('region', { name: 'Selected item' });
  await within(detail).findByRole('table', { name: 'Side by side diff' });
  await user.click(within(detail).getByRole('radio', { name: 'Inline' }));
  await within(detail).findByRole('table', { name: 'Inline diff' });
  firstVisit.unmount();

  render(<InboxHarness transport={server.transport} />);
  const reloaded = await screen.findByRole('region', { name: 'Selected item' });
  expect(await within(reloaded).findByRole('table', { name: 'Inline diff' })).toBeDefined();
  expect(within(reloaded).getByRole('radio', { name: 'Inline' }).getAttribute('aria-checked')).toBe(
    'true',
  );
});
