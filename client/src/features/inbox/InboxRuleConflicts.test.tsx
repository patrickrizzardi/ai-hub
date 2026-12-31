import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { conflictTask, ruleSyncTask, waitingCard } from './testCards';
import { fakeInboxServer, InboxHarness } from './testServer';
import { heldGate } from '@/test/kit';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const path = '.claude/rules/branching.md';

// Bug: Chief approves a "Rule sync conflict" with only the one-line reason in front of him; or the
// diff reads the wrong way round, or a side deleted in the repository or the hub is shown as the
// text "null" or not said; or the layout toggle does nothing; or a decided conflict keeps its diff. Tier: Medium (the Inbox's conflict flow).
test('a conflict card shows the repository version against the hub version, in either layout', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer(
    [],
    [conflictTask(), conflictTask({ id: 902, title: 'Rule sync conflict: naming' })],
  );
  server.ruleSync.conflicts.set(901, {
    taskId: 901,
    projectId: 3,
    path,
    fileText: '# Branching\nCut from main.\n',
    hubText: '# Branching\nCut from develop.\n',
  });
  server.ruleSync.conflicts.set(902, {
    taskId: 902,
    projectId: 3,
    path: '.claude/rules/naming.md',
    fileText: '# Naming\nUse kebab case.\n',
    hubText: null,
  });
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /Rule sync conflict: branching/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(
    await within(detail).findByRole('heading', {
      name: `${path}: repository version → hub version`,
    }),
  ).toBeDefined();
  const side = within(detail).getByRole('table', { name: 'Side by side diff' });
  // the changed word is marked, so a line's text is read off the table, not matched as one element
  expect(side.textContent).toContain('Cut from main.');
  expect(side.textContent).toContain('Cut from develop.');

  await user.click(within(detail).getByRole('radio', { name: 'Inline' }));
  const inline = within(detail).getByRole('table', { name: 'Inline diff' });
  expect(inline.textContent).toContain('Cut from main.');
  expect(inline.textContent).toContain('Cut from develop.');

  // a side deleted in the hub is said so and diffed against empty text
  await user.click(within(waiting).getByRole('option', { name: /Rule sync conflict: naming/ }));
  expect(
    await within(detail).findByRole('heading', {
      name: '.claude/rules/naming.md: repository version → deleted in the hub',
    }),
  ).toBeDefined();
  expect(within(detail).getByText('Use kebab case.')).toBeDefined();
  expect(within(detail).queryByText('null')).toBeNull();

  // a decided conflict stays on screen with its confirmation but no longer shows a diff to judge by
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect(await within(detail).findByText('Approved.')).toBeDefined();
  expect(within(detail).queryByRole('table')).toBeNull();
  expect(within(detail).queryByRole('heading', { name: /repository version/ })).toBeNull();
});

// Bug: the conflicts read fails and the pane silently shows nothing, so Chief judges on the reason
// alone without knowing there was more; or an ordinary approval card grows a diff section or an
// error, or asks the hub for conflicts at all. Tier: Medium (the Inbox's conflict flow, error state).
test('a failed read says so on the conflict card, and an ordinary card is left as it was', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [conflictTask(), waitingCard(), ruleSyncTask()]);
  server.ruleSync.conflictsRefusal = 'The rule sync store is down.';
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /Rule sync conflict: branching/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const alert = await within(detail).findByRole('alert');
  expect(alert.textContent).toContain('The two versions could not be loaded.');
  expect(alert.textContent).toContain('The hub hit an error (500)');
  expect(within(detail).getByRole('button', { name: 'Approve' })).toBeDefined();

  await user.click(within(waiting).getByRole('option', { name: /Replace the GPU fan/ }));
  await within(detail).findByRole('heading', { name: 'Replace the GPU fan' });
  expect(within(detail).queryByRole('alert')).toBeNull();
  expect(within(detail).queryByRole('table')).toBeNull();
  expect(within(detail).queryByRole('heading', { name: 'The two versions' })).toBeNull();
  await waitFor(() => expect(server.reads('/rule-sync/conflicts')).toBe(1));
});

// Bug: a conflict card arrives while another is held in the Inbox, and until its own read lands the
// pane shows neither a diff nor a loading line, so it reads as an ordinary card Chief can approve
// unseen. Tier: Medium (the Inbox's conflict flow, loading state).
test('a conflict card that arrives while the list is held shows a loading line until its diff lands', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [conflictTask()]);
  server.ruleSync.conflicts.set(901, {
    taskId: 901,
    projectId: 3,
    path,
    fileText: '# Branching\nCut from main.\n',
    hubText: '# Branching\nCut from develop.\n',
  });
  let releaseConflicts: () => void = () => undefined;
  let conflictsHeld: Promise<void> | null = null;
  const transport = {
    ...server.transport,
    fetch: async (...args: Parameters<typeof server.transport.fetch>): Promise<Response> => {
      if (conflictsHeld !== null && String(args[0]).endsWith('/rule-sync/conflicts')) {
        await conflictsHeld;
      }
      return server.transport.fetch(...args);
    },
  };
  render(<InboxHarness transport={transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /Rule sync conflict: branching/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  await within(detail).findByRole('table', { name: 'Side by side diff' });

  // a second conflict starts waiting; its read is slow, and the held list does not contain it
  server.ruleSync.conflicts.set(902, {
    taskId: 902,
    projectId: 3,
    path: '.claude/rules/naming.md',
    fileText: '# Naming\nUse kebab case.\n',
    hubText: '# Naming\nUse snake case.\n',
  });
  const conflictsGate = heldGate();
  conflictsHeld = conflictsGate.promise;
  releaseConflicts = conflictsGate.release;
  await server.push({
    type: 'rowUpdated',
    kind: 'task',
    row: conflictTask({ id: 902, title: 'Rule sync conflict: naming', version: 1 }),
  });
  await user.click(within(waiting).getByRole('option', { name: /Rule sync conflict: naming/ }));
  expect(
    await within(detail).findByRole('status', { name: 'Loading the two versions' }),
  ).toBeDefined();
  expect(within(detail).queryByRole('table')).toBeNull();

  releaseConflicts();
  expect(
    await within(detail).findByRole('heading', {
      name: '.claude/rules/naming.md: repository version → hub version',
    }),
  ).toBeDefined();
  expect(within(detail).queryByRole('status', { name: 'Loading the two versions' })).toBeNull();
});
