import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { ruleSyncTask, waitingCard } from './testCards';
import { unimportableCard } from './ruleSyncFake';
import { fakeInboxServer, InboxHarness } from './testServer';

afterEach(cleanup);

const fits = 'Applies when cutting or naming a branch in Storefront';

// Bug: an unimportable-rule card opens the generic Approve and Reject, whose buttons only move the card
// and never fix or import anything; or Fix and import is pressable while a field is still refused;
// or a description is cut for the owner; or the answer after a fix vanishes when the card leaves
// the hub's list (it 404s once the fixed file lands). Tier: Medium (the Inbox's rule-card flow:
// read the problem, correct the field, fix, and keep the answer).
test('the owner shortens an over-long description, fixes and imports, and the answer stays', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([], [ruleSyncTask(), waitingCard()], [], [unimportableCard()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /Rule sync cannot import/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });

  // the problem as the hub words it, the editable fields, and no button that claims what it does not do
  expect(
    await within(detail).findByText('The description is 301 characters; the limit is 255.'),
  ).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(within(detail).queryByRole('button', { name: 'Reject' })).toBeNull();
  const fix = within(detail).getByRole('button', { name: 'Fix and import' });
  expect(fix.getAttribute('aria-disabled')).toBe('true');
  expect(within(detail).getByText('Always · from the file, unchanged')).toBeDefined();

  // still over: the hub's check says so and nothing is cut for the owner
  const description = within(detail).getByRole('textbox', { name: 'Description' });
  await user.clear(description);
  await user.paste('y'.repeat(262));
  expect(within(detail).getByText('7 characters over')).toBeDefined();
  expect(within(detail).getByText('was 301')).toBeDefined();
  expect((description as HTMLTextAreaElement).value).toHaveLength(262);
  expect(fix.getAttribute('aria-disabled')).toBe('true');

  // short enough: the hub's check passes and the button turns on
  await user.clear(description);
  await user.paste(fits);
  await waitFor(() => expect(fix.getAttribute('aria-disabled')).toBe('false'));
  expect(server.posted('/rule-sync/unimportable/812/check')).toEqual({ description: fits });
  await user.click(fix);

  expect(await within(detail).findByText('Imported.')).toBeDefined();
  expect(server.posted('/rule-sync/unimportable/812/fix')).toEqual({ description: fits });
  const pullRequest = within(detail).getByRole('link', { name: 'rules-sync PR #142' });
  expect(pullRequest.getAttribute('href')).toBe('https://github.com/acme/storefront/pull/142');
  const decided = screen.getByRole('listbox', { name: 'Decided' });
  expect(within(decided).getByRole('option', { name: /Rule sync cannot import/ })).toBeDefined();

  // the hub's list no longer holds the card (it would 404 now): the answer already in hand stays
  await waitFor(() => expect(server.reads('/rule-sync/unimportable')).toBeGreaterThan(1));
  expect(within(detail).getByText('Imported.')).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Fix and import' })).toBeNull();
});

// Bug: a name the hub refuses (a clash found at fix time) closes the card or loses what the owner
// typed; or the live name check says nothing; or Dismiss claims an action it does not do.
test('a name checked live, a refusal that keeps the fields, then Dismiss imports nothing', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer(
    [],
    [ruleSyncTask()],
    [],
    [
      unimportableCard({
        problems: [
          {
            kind: 'nameTaken',
            field: 'name',
            message: 'The name branching already exists in Storefront.',
            value: 'branching',
            clash: { ruleId: 91, projectId: 3, projectName: 'Storefront' },
          },
        ],
        fields: { name: 'branching', description: fits, trigger: { by: 'ALWAYS' } },
      }),
    ],
  );
  server.ruleSync.takenNames.add('branching');
  server.ruleSync.racedNames.add('branching-guide');
  render(<InboxHarness transport={server.transport} />);

  const detail = await screen.findByRole('region', { name: 'Selected item' });
  expect(
    await within(detail).findByText('The name branching already exists in Storefront.'),
  ).toBeDefined();
  expect(
    within(detail).getByRole('link', { name: 'Open the existing rule' }).getAttribute('href'),
  ).toBe('/library?section=rules&id=91');

  // a taken name is refused as it is typed; a free one says so
  const name = within(detail).getByRole('textbox', { name: 'Name' });
  await user.clear(name);
  await user.paste('branching');
  expect((name as HTMLInputElement).value).toBe('branching');
  await user.clear(name);
  await user.paste('branching-guide');
  expect(await within(detail).findByText('No rule in Storefront has this name')).toBeDefined();
  // the steps say what will be rewritten, and that the file keeps its path
  expect(within(detail).getByText('name: branching-guide')).toBeDefined();
  expect(within(detail).getByText(/The file keeps its path/)).toBeDefined();

  // a rule with that name was added meanwhile: the hub refuses, the card stays and the fields are kept
  const fix = within(detail).getByRole('button', { name: 'Fix and import' });
  await user.click(fix);
  expect(await within(detail).findByRole('alert')).toBeDefined();
  expect(within(detail).getByRole('alert').textContent).toContain(
    'Not imported: a rule named branching-guide was added since you opened this. Pick another name.',
  );
  expect((name as HTMLInputElement).value).toBe('branching-guide');
  expect(within(detail).queryByText('Imported.')).toBeNull();

  // Dismiss closes the card with nothing imported
  await user.click(within(detail).getByRole('button', { name: 'Dismiss' }));
  expect(await within(detail).findByText('Dismissed')).toBeDefined();
  expect(server.requests.some((one) => one.path.endsWith('/dismiss'))).toBe(true);
  expect(
    within(screen.getByRole('listbox', { name: 'Decided' })).getByRole('option', {
      name: /Rule sync cannot import/,
    }),
  ).toBeDefined();
});
