import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  agentDelete,
  agentUpdate,
  entryOfDetail,
  fakeInboxServer,
  gitRequest,
  InboxHarness,
  orgChange,
  roleDelete,
  runbookCreate,
  staleUpdate,
} from './testServer';

afterEach(cleanup);

// Bug: a change an agent proposes is applied without the owner seeing what it does (no reason, no
// diff, no warning that it widens permissions, an edited line with nothing inside it marked or an
// unrelated replacement marked as noise), or approving does not apply and say so, or a refusal
// from the hub (the name is taken now) is lost so the owner thinks it went through, or a rejection
// loses the owner's note. Tier: Medium (the Inbox's decision flow over agent-proposed library changes).
test('the owner reads a change, approves one, is refused on another and rejects it with a note', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([agentUpdate(), runbookCreate()]);
  render(<InboxHarness transport={server.transport} />);

  // what waits: the list and the count in the top bar
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  expect(within(waiting).getAllByRole('option')).toHaveLength(2);
  expect(screen.getByRole('link', { name: 'Inbox, 2 waiting' })).toBeDefined();

  // a change shows the agent's reason, what it adds, and the text diff
  await user.click(within(waiting).getByRole('option', { name: /agent Doc Reviewer/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByText(/kept passing docs with dead links/)).toBeDefined();
  expect(within(detail).getByText('This change adds Bash')).toBeDefined();
  expect(within(detail).getByText('Run the link checker with Bash.')).toBeDefined();
  // a line edited word by word has its new words marked on both sides' pair, and a line replaced
  // by an unrelated one has none
  const diff = within(detail).getByRole('table', { name: 'Side by side diff' });
  expect(diff.querySelectorAll('mark').length).toBe(1);
  expect(within(diff).getByText('and links').tagName).toBe('MARK');

  // approving applies it, says so, and moves it to Decided
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect(await within(detail).findByText('Agent Doc Reviewer is updated.')).toBeDefined();
  expect(screen.getByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();
  const decided = screen.getByRole('listbox', { name: 'Decided' });
  expect(within(decided).getByRole('option', { name: /Doc Reviewer.*Approved/ })).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Approve' })).toBeNull();

  // the hub refuses an approval (the name is taken now): its message shows, the request stays
  // waiting, and the request is read again so the page shows what the hub holds
  await user.click(within(waiting).getByRole('option', { name: /new runbook: Close out a plan/ }));
  const refusal = 'You already have another runbook named Close out a plan. It stays pending.';
  server.refuse.set(2, refusal);
  const readsBefore = server.reads('/library-changes/2');
  await user.click(await within(detail).findByRole('button', { name: 'Approve' }));
  expect((await within(detail).findByRole('alert')).textContent).toContain(refusal);
  await waitFor(() => expect(server.reads('/library-changes/2')).toBeGreaterThan(readsBefore));
  expect(screen.getByRole('link', { name: 'Inbox, 1 waiting' })).toBeDefined();

  // rejecting asks why, and sends the owner's note
  await user.click(within(detail).getByRole('button', { name: 'Reject' }));
  await user.type(within(detail).getByLabelText('Why? The agent reads this'), 'Reuse the old one.');
  await user.click(within(detail).getByRole('button', { name: 'Send rejection' }));
  expect(await within(detail).findByText('Rejection sent.')).toBeDefined();
  expect(server.posted('/library-changes/2/reject')).toEqual({ note: 'Reuse the old one.' });
  expect(within(detail).getByText('Reuse the old one.')).toBeDefined();
});

// Bug: a proposal the item has moved on from can still be approved and overwrites the owner's
// later edit, or a request an agent files while the page is open never shows. Tier: Medium (the
// Inbox's stale guard and its live updates).
test('a stale change cannot be approved, and a change an agent proposes meanwhile appears', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([staleUpdate()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  expect(
    await within(waiting).findByRole('option', { name: /Security Reviewer.*Stale/ }),
  ).toBeDefined();
  await user.click(within(waiting).getByRole('option', { name: /Security Reviewer/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const approve = await within(detail).findByRole('button', { name: 'Approve' });
  expect(approve.hasAttribute('disabled')).toBe(true);
  expect(within(detail).getByText(/changed after Agent Author proposed this/)).toBeDefined();

  // the frame carries ISO times and no diff, as the hub pushes it; the page reads the request whole
  const arrived = { ...runbookCreate(), id: 4, createdAt: new Date().toISOString() };
  server.changes.set(4, arrived);
  await server.push({ type: 'rowUpdated', kind: 'libraryChange', row: entryOfDetail(arrived) });
  expect(
    await within(screen.getByRole('listbox', { name: 'Waiting on you' })).findByRole('option', {
      name: /new runbook: Close out a plan/,
    }),
  ).toBeDefined();
  expect(screen.getByRole('link', { name: 'Inbox, 2 waiting' })).toBeDefined();
});

// Bug: an org chart change is approved without the owner seeing what it does: the amber box for a
// dispatch or consult it gains, its edits in order, a seat it leaves with no leader, the hub tools
// that move with the lines; or its list row does not say it is an org chart change and how big.
// Tier: High (the owner's last look before an agent's reach widens).
test('an org chart change shows its edits and what they do, and approves whole', async () => {
  const user = userEvent.setup();
  const server = fakeInboxServer([orgChange()]);
  render(<InboxHarness transport={server.transport} />);
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });

  await user.click(within(waiting).getByRole('option', { name: /org chart: 2 changes/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(
    await within(detail).findByText(
      'This change lets planner dispatch executor and recon and planner consult each other',
    ),
  ).toBeDefined();
  expect(
    within(detail)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    'Add a delegate line: planner → executor.',
    'Change the line planner → recon from delegate to consult.',
  ]);
  expect(
    within(detail).getByText(
      'recon is left with no leader and no line from you: it becomes unattached.',
    ),
  ).toBeDefined();
  expect(
    within(detail).getByText(
      'Hub tools: executor gains ask_agent. recon loses ask_agent and gains consult_agent. planner gains consult_agent.',
    ),
  ).toBeDefined();

  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  expect(await within(detail).findByText('The org chart is updated.')).toBeDefined();
  expect(
    server.requests.some((r) => r.method === 'POST' && r.path === '/library-changes/6/approve'),
  ).toBe(true);
});

// Bug: a delete an agent proposes is approved without the owner seeing what goes with it (a live
// session, the rules and runbooks each agent loses with a role), or its Approve reads like an
// update's and the list row hides that it deletes. Tier: High (the owner's last look before data is
// destroyed).
test('a delete shows what it takes away, and approving it is a Delete', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([agentDelete(), roleDelete()]);
  render(<InboxHarness transport={server.transport} />);
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });

  await user.click(within(waiting).getByRole('option', { name: /delete role: writers/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const doc = await within(detail).findByRole('region', { name: 'Doc Reviewer' });
  expect(within(doc).getByText('− rules: Write plainly')).toBeDefined();

  await user.click(
    within(waiting).getByRole('option', { name: /delete agent: Release Notes Writer/ }),
  );
  expect(await within(detail).findByText(/is in a live session right now/)).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Approve' })).toBeNull();
  await user.click(within(detail).getByRole('button', { name: 'Delete' }));
  expect(await within(detail).findByText('Agent Release Notes Writer is deleted.')).toBeDefined();
  expect(
    server.requests.some((r) => r.method === 'POST' && r.path === '/library-changes/4/approve'),
  ).toBe(true);
});

// Bug: a git request's pull request or issue body shown as raw text (the owner approves markdown
// they cannot read as it will show), HTML in a body an agent wrote turned into elements on the
// owner's page, or a merge request with no way to open the pull request it merges. Tier: Medium
// (the Inbox's git request view, over text an agent wrote).
test('a git request shows its body as markdown and links the pull request a merge is for', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([
    gitRequest(21, {
      action: 'prCreate',
      name: 'Open a pull request from agent/cart into main in patrick/ai-hub',
      title: 'Cart',
      content: '## Summary\n\n- adds the cart\n\n<img src=x onerror=alert(1)>',
    }),
    gitRequest(22, {
      action: 'prMerge',
      name: 'Merge pull request #12 (agent/cart into main) in patrick/ai-hub',
      prNumber: 12,
      method: 'squash',
    }),
  ]);
  render(<InboxHarness transport={server.transport} />);
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });

  await user.click(within(waiting).getByRole('option', { name: /Open a pull request/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByRole('heading', { name: 'Summary' })).toBeDefined();
  expect(within(detail).getByRole('listitem').textContent).toBe('adds the cart');
  expect(within(detail).queryByRole('img')).toBeNull();
  expect(
    within(detail).getByText(/its number and link show here once you approve it/),
  ).toBeDefined();

  await user.click(within(waiting).getByRole('option', { name: /Merge pull request #12/ }));
  const link = await within(detail).findByRole('link', { name: '#12 on GitHub' });
  expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual([
    'https://github.com/patrick/ai-hub/pull/12',
    '_blank',
  ]);
});
