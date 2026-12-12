import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ItemAgent } from '@shared/validation/ItemAgents';
import userEvent from '@testing-library/user-event';
import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import { afterEach, expect, test } from 'bun:test';

import {
  agentDelete,
  agentUpdate,
  clashedCard,
  entryOfDetail,
  fakeInboxServer,
  foldedAgentUpdate,
  gitRequest,
  InboxHarness,
  orgChange,
  roleDelete,
  ruleCreate,
  runbookCreate,
  runbookMove,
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

// Bug: the owner is shown a "stale" card with Reject as the only way out (so he rejects it and
// tells the author to redo it), or a card several agents wrote to shows only the last author's
// reason, or an approval that clashed reads "Applied". Tier: Medium (the Inbox's Library-change
// card: every author, one Approve, and a clash going back to the authors).
test('a card lists every author, and an approval that clashes sends it back with no button left', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([foldedAgentUpdate()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  expect(
    within(waiting).getByRole('option', { name: /Agent Author and Rule Writer/ }),
  ).toBeDefined();
  await user.click(within(waiting).getByRole('option', { name: /agent Doc Reviewer/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const reasons = await within(detail).findByRole('region', { name: 'Reasons' });
  expect(within(reasons).getByText('Doc Reviewer needs Bash for the link checker.')).toBeDefined();
  expect(within(reasons).getByText('Its definition should say to run the checker.')).toBeDefined();
  // a normal card: Approve and Reject, and no stale refusal
  expect(within(detail).getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(
    false,
  );
  expect(within(detail).getByRole('button', { name: 'Reject' })).toBeDefined();

  // the item moved in the same lines: the hub sends the card back to its authors
  server.clashOnApprove.set(1, {
    text: 'The definition was changed in the same lines.',
    since: new Date().toISOString(),
    redoable: true,
    beingUpdatedBy: ['Agent Author', 'Rule Writer'],
  });
  await user.click(within(detail).getByRole('button', { name: 'Approve' }));
  // the approval names the card as read: its two authors, so a fold since is refused by the hub
  expect(server.posted('/library-changes/1/approve')).toEqual({ revision: 2 });
  expect(
    await within(detail).findByText(/Sent back to Agent Author and Rule Writer/),
  ).toBeDefined();
  expect(within(detail).queryByText(/Applied\./)).toBeNull();
  expect(within(detail).getByText(/Being updated by Agent Author, Rule Writer\./)).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(within(detail).queryByRole('button', { name: 'Reject' })).toBeNull();
  expect(within(detail).queryByRole('button', { name: 'Dismiss' })).toBeNull();
  expect(within(waiting).getByRole('option', { name: /Being updated/ })).toBeDefined();
});

// Bug: a card returned to its authors, or its redo, never reaches an open Inbox (a push of the
// entry is ignored), so the owner keeps a stale Approve, or a request an agent files while the page
// is open never shows. Tier: Medium (the Inbox's live updates).
test('a card returned to its authors and its redo arrive live, and so does a new request', async () => {
  const server = fakeInboxServer([agentUpdate()]);
  render(<InboxHarness transport={server.transport} />);
  const user = userEvent.setup({ delay: null });
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /agent Doc Reviewer/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByRole('button', { name: 'Approve' })).toBeDefined();

  // the hub returns it to its author after a clash (a pushed entry, no diff)
  const returned = clashedCard();
  server.changes.set(1, returned);
  await server.push({ type: 'rowUpdated', kind: 'libraryChange', row: entryOfDetail(returned) });
  expect(await within(detail).findByText(/Being updated by Agent Author\./)).toBeDefined();
  expect(within(detail).queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(within(detail).queryByRole('button', { name: 'Reject' })).toBeNull();

  // the author's redo lands on the same card and clears the clash
  const redone = agentUpdate();
  server.changes.set(1, redone);
  await server.push({ type: 'rowUpdated', kind: 'libraryChange', row: entryOfDetail(redone) });
  expect(await within(detail).findByRole('button', { name: 'Approve' })).toBeDefined();
  expect(within(detail).getByRole('button', { name: 'Reject' })).toBeDefined();
  expect(within(detail).queryByText(/Being updated/)).toBeNull();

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

// Bug: a card nobody can redo (its authors are gone, or its item is) offers Approve or a Reject that
// asks for a note nobody reads, or Reject is the only button there is. Tier: Medium (the Inbox's
// Library-change card when no author can be reached); an org chart change stands for every kind.
test('a card nobody can update offers only Dismiss, which closes it with no note', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([
    clashedCard({ redoable: false, beingUpdatedBy: [] }, orgChange()),
  ]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  expect(
    await within(waiting).findByRole('option', { name: /Nobody can update it/ }),
  ).toBeDefined();
  await user.click(within(waiting).getByRole('option', { name: /org chart: 2 changes/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const dismiss = await within(detail).findByRole('button', { name: 'Dismiss' });
  expect(
    within(detail).getAllByRole('button', { name: /^(Approve|Reject|Dismiss)$/ }),
  ).toHaveLength(1);

  await user.click(dismiss);
  expect(await within(detail).findByText('Dismissed.')).toBeDefined();
  expect(server.posted('/library-changes/6/reject')).toEqual({ note: undefined });
  expect(within(detail).queryByRole('button', { name: 'Dismiss' })).toBeNull();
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

// Bug (shipped): a request the hub filed itself (a merge from the release sweep, a rules sync) has
// no proposing agent and no session, and its reason read "Reason from Deleted agent", so the owner
// took it for a stale item of an agent that was gone. Tier: Medium (the Inbox's git request view).
test('a git request the hub filed itself reads as coming from the hub, not from a deleted agent', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([
    gitRequest(
      23,
      {
        action: 'prMerge',
        name: 'Merge pull request #34 (agent/cart into main) in patrick/ai-hub',
      },
      { proposerAgentId: null, proposerAgentName: null, proposerSessionId: null },
    ),
  ]);
  render(<InboxHarness transport={server.transport} />);
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });

  await user.click(within(waiting).getByRole('option', { name: /Merge pull request #34/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByText('Reason from The hub')).toBeDefined();
  expect(screen.queryByText(/Deleted agent/)).toBeNull();
});

// Bug (shipped): the page was rebuilt for a hub that sends each request's `authors`, while the hub
// still running was an older one that did not; the unchecked list reached the row renderer and
// React Router showed "Unexpected Application Error!" in place of the Inbox. Tier: Medium (the
// Inbox's read of the hub's list at the HTTP boundary).
test('a list entry missing authors shows what is unreadable, not a crash', async () => {
  const server = fakeInboxServer([agentUpdate()]);
  const { authors: _authors, ...olderHubEntry } = entryOfDetail(agentUpdate());
  render(
    <InboxHarness
      transport={{
        ...server.transport,
        fetch: async (input, init) =>
          input.endsWith('/library-changes?status=all')
            ? Response.json([olderHubEntry])
            : server.transport.fetch(input, init),
      }}
    />,
  );

  expect(await screen.findByText('The inbox did not load')).toBeDefined();
  expect(screen.getByText(/can't read: 0\.authors\b.*older than this page/)).toBeDefined();
});

// Bug: a pending agent request filed before agents had a default watch and a read access, which the
// hub still sends with neither in `base` and `proposed`, is refused as unreadable, so the owner
// cannot open it to approve it. Tier: Medium (the Inbox's read of one request at the HTTP boundary).
test('a request filed before agents had a default watch still opens', async () => {
  const user = userEvent.setup({ delay: null });
  const request = agentUpdate();
  if (request.kind !== 'agent' || request.base === null) {
    throw new Error('agentUpdate is an agent update');
  }
  const { defaultWatch: _baseWatch, boardScope: _baseScope, ...base } = request.base;
  const { defaultWatch: _watch, boardScope: _scope, ...proposed } = request.proposed;
  const server = fakeInboxServer([{ ...request, base, proposed } as typeof request]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  await user.click(within(waiting).getByRole('option', { name: /agent Doc Reviewer/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  expect(await within(detail).findByText(/kept passing docs with dead links/)).toBeDefined();
  expect(within(detail).getByText('This change adds Bash')).toBeDefined();
});

// Bug: the owner reads "change 1947" or "agent 4" in an agent's message and cannot find the item
// (the search misses an id, a "#" breaks it, a number matches a longer one), or a search with no
// match leaves an empty list with no way out. Tier: Medium (the Inbox's search over what the list holds).
test('searching finds an item by its own id or its target id, with or without #, and a miss says so', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([agentUpdate({ targetId: 4 }), runbookCreate()]);
  render(<InboxHarness transport={server.transport} />);
  const search = await screen.findByRole('searchbox', { name: 'Search the Inbox' });
  const waiting = (): HTMLElement => screen.getByRole('listbox', { name: 'Waiting on you' });

  // the request's own id, then the id of what it changes: both find the agent change only
  await user.type(search, '#1');
  expect(within(waiting()).getAllByRole('option')).toHaveLength(1);
  expect(within(waiting()).getByRole('option', { name: /agent Doc Reviewer/ })).toBeDefined();
  await user.clear(search);
  await user.type(search, '4');
  expect(within(waiting()).getByRole('option', { name: /agent Doc Reviewer/ })).toBeDefined();
  expect(screen.getByText('1 of 2 items match · 1 waiting')).toBeDefined();

  // a number matches only the whole id: 2 finds change 2, and "20" finds nothing
  await user.clear(search);
  await user.type(search, '2');
  expect(within(waiting()).getByRole('option', { name: /new runbook/ })).toBeDefined();
  await user.clear(search);
  await user.type(search, '20');
  expect(screen.getByRole('heading', { name: 'Nothing matches “20”' })).toBeDefined();
  expect(
    screen.getByText('Searched all 2 items, waiting and decided, of every kind.'),
  ).toBeDefined();

  // a match in another kind: the chosen kind says none match and offers the rest
  await user.clear(search);
  await user.type(search, 'Doc Reviewer');
  await user.click(screen.getByRole('button', { name: /^Approvals/ }));
  expect(screen.getByRole('heading', { name: 'No approvals match “Doc Reviewer”' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Show all kinds' }));
  expect(within(waiting()).getByRole('option', { name: /agent Doc Reviewer/ })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(within(waiting()).getAllByRole('option')).toHaveLength(2);
});

// Bug: the owner cannot tell whether a rule or runbook change is global or for one project, how it
// loads, or which agents it adds or drops, so he works scope out from the text by hand, or an update
// that drops agents hides behind a total. Tier: Medium (the scope strip of a rule or runbook change).
test('a new rule and a runbook moved into a project open with the scope strip, split into gains, losses and keeps', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([ruleCreate(), runbookMove()]);
  const engineering = { id: 10, name: 'engineering', description: '' };
  const agent = (id: number, name: string, how: 'role' | 'project'): ItemAgent => ({
    id,
    name,
    byHand: false,
    viaRoles: how === 'role' ? [engineering] : [],
  });
  server.reaches.set(3, {
    before: null,
    after: [agent(1, 'Library Fixer', 'role'), agent(2, 'Scout', 'role')],
  });
  server.reaches.set(4, {
    before: [
      agent(1, 'Library Fixer', 'role'),
      agent(2, 'Scout', 'role'),
      agent(3, 'Backend', 'role'),
    ],
    after: [agent(2, 'Scout', 'project'), agent(4, 'Frontend Engineer', 'project')],
  });
  render(<InboxHarness transport={server.transport} />);
  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const fact = (name: string): HTMLElement => within(detail).getByRole('group', { name });

  // a new rule: its facts as they will be, no "Changed" marks, and the table drops what the strip says
  await user.click(within(waiting).getByRole('option', { name: /new rule: Screenshot/ }));
  expect(await within(detail).findByText('new rule · gets an id when approved')).toBeDefined();
  expect(await within(fact('Reaches')).findByText('2 agents')).toBeDefined();
  expect(within(fact('Applies in')).getByText('Global')).toBeDefined();
  expect(within(fact('Trigger')).getByText('When relevant')).toBeDefined();
  expect(within(fact('Roles')).getByText('engineering')).toBeDefined();
  expect(
    within(fact('Reaches')).getByText(/via engineering:/).parentElement?.textContent,
  ).toContain('Library Fixer, Scout');
  expect(within(detail).queryByText('Changed')).toBeNull();
  const created = within(detail).getByRole('table', { name: 'New rule' });
  expect(within(created).queryByText('Roles')).toBeNull();
  expect(within(created).getByText('Name')).toBeDefined();

  // a runbook moved into a project: each changed fact is marked with its old value, and who it
  // reaches is split, so the two agents it drops cannot hide behind the total
  await user.click(within(waiting).getByRole('option', { name: /runbook Close out a plan/ }));
  expect(await within(fact('Reaches')).findByText('2 agents')).toBeDefined();
  expect(within(fact('Applies in')).getByText('ai-hub')).toBeDefined();
  expect(within(fact('Applies in')).getByText('Changed')).toBeDefined();
  expect(within(fact('Applies in')).getByText('Global').tagName).toBe('S');
  expect(within(fact('Roles')).getByText('engineering').tagName).toBe('SPAN');
  expect(within(fact('Roles')).getByText('Changed')).toBeDefined();
  expect(within(fact('How agents get it')).getByText('unchanged')).toBeDefined();
  expect(within(fact('How agents get it')).queryByText('Changed')).toBeNull();
  const reaches = fact('Reaches');
  expect(within(reaches).getByText('was 3')).toBeDefined();
  expect(within(reaches).getByText('Gain it (1):').parentElement?.textContent).toContain(
    'Frontend Engineer',
  );
  expect(within(reaches).getByText('Lose it (2):').parentElement?.textContent).toContain(
    'Library Fixer, Backend',
  );
  expect(within(reaches).getByText('Keep it (1):').parentElement?.textContent).toContain('Scout');
});

// Bug (Chief, 2026-12-10): a pending change revised after it was filed looked like an old item, so
// the revised text went unread. Tier: Medium (the Inbox's list of waiting changes).
test('a revised change is marked updated until the owner opens it', async () => {
  const user = userEvent.setup({ delay: null });
  const revised = { ...foldedAgentUpdate(), updated: true } as LibraryChangeDetail;
  const server = fakeInboxServer([revised, runbookCreate()]);
  render(<InboxHarness transport={server.transport} />);

  const waiting = await screen.findByRole('listbox', { name: 'Waiting on you' });
  const row = within(waiting).getByRole('option', { name: /agent Doc Reviewer/ });
  expect(within(row).getByText('Updated')).toBeDefined();
  expect(within(waiting).getByRole('option', { name: /new runbook/ }).textContent).not.toContain(
    'Updated',
  );

  await user.click(row);
  await waitFor(() =>
    expect(
      within(within(waiting).getByRole('option', { name: /agent Doc Reviewer/ })).queryByText(
        'Updated',
      ),
    ).toBeNull(),
  );
  expect(
    server.requests.filter((r) => r.method === 'POST' && r.path === '/library-changes/1/opened'),
  ).toHaveLength(1);
});
