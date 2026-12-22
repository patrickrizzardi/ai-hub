import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { conflictTask } from './testCards';
import { fakeInboxServer, InboxHarness } from './testServer';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const numbered = (replaced: number): string =>
  Array.from({ length: 30 }, (_, index) =>
    index + 1 === replaced ? 'Cut from develop.' : `Rule line ${index + 1}`,
  ).join('\n');

const openConflictDiff = async (): Promise<{
  readonly detail: HTMLElement;
  readonly remount: () => Promise<HTMLElement>;
}> => {
  const server = fakeInboxServer([], [conflictTask()]);
  server.ruleSync.conflicts.set(901, {
    taskId: 901,
    projectId: 3,
    path: '.claude/rules/branching.md',
    fileText: numbered(0),
    hubText: numbered(15),
  });
  const view = render(<InboxHarness transport={server.transport} />);
  const detail = await screen.findByRole('region', { name: 'Selected item' });
  await within(detail).findByRole('table', { name: 'Side by side diff' });
  const remount = async (): Promise<HTMLElement> => {
    view.unmount();
    render(<InboxHarness transport={server.transport} />);
    const reloaded = await screen.findByRole('region', { name: 'Selected item' });
    await within(reloaded).findByRole('table');
    return reloaded;
  };
  return { detail, remount };
};

test('Medium: a long rule diff shows every line, and Full file is forgotten on reload', async () => {
  const user = userEvent.setup({ delay: null });
  const { detail, remount } = await openConflictDiff();

  expect(
    within(detail).getByRole('radio', { name: 'Changes only' }).getAttribute('aria-checked'),
  ).toBe('true');
  expect(within(detail).queryByText('Rule line 1')).toBeNull();
  expect(within(detail).getAllByText('Rule line 14').length).toBeGreaterThan(0);

  await user.click(within(detail).getByRole('radio', { name: 'Inline' }));
  const gap = await within(detail).findByRole('button', {
    name: 'Show 11 unchanged lines, 1 to 11',
  });
  expect(within(detail).queryByText('Rule line 1')).toBeNull();

  await user.click(gap);
  expect(within(detail).getByText('Rule line 1')).toBeDefined();
  expect(
    within(detail)
      .getByRole('button', { name: 'Hide unchanged lines 1 to 11' })
      .getAttribute('aria-expanded'),
  ).toBe('true');

  await user.click(within(detail).getByRole('radio', { name: 'Full file' }));
  expect(within(detail).queryByRole('button', { name: /unchanged lines/ })).toBeNull();
  expect(within(detail).getByText('Rule line 1')).toBeDefined();

  const reloaded = await remount();
  expect(
    within(reloaded).getByRole('radio', { name: 'Full file' }).getAttribute('aria-checked'),
  ).toBe('true');
  expect(within(reloaded).queryByRole('button', { name: /unchanged lines/ })).toBeNull();
});
