import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeServer, LibraryHarness } from './testServer';

afterEach(cleanup);

const lastRequest = (
  requests: ReturnType<typeof fakeServer>['requests'],
  method: string,
  path: string,
): unknown =>
  requests.filter((request) => request.method === method && request.path === path).at(-1)?.body;

// Bug: Save sends a partial agent body (an update replaces every list, so a missing one clears it) or the returned row is not swapped in. Tier: Medium (user flow).
test('editing and saving an agent sends the whole body and shows the saved row', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  const name = await screen.findByRole('textbox', { name: 'Name' });
  await user.clear(name);
  await user.type(name, 'executor-two');
  await user.click(screen.getByRole('radio', { name: 'sonnet' }));
  expect(screen.getByText('Unsaved changes', { selector: 'footer *' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await screen.findByRole('heading', { name: 'executor-two' });
  expect(lastRequest(server.requests, 'PUT', '/agents/1')).toEqual({
    name: 'executor-two',
    definition: 'You are executor.',
    defaultModel: 'sonnet',
    defaultEffort: 'high',
    tools: ['Read'],
    roleIds: [],
    ruleIds: [101],
    runbookIds: [],
    projectIds: [1],
    excludedRuleIds: [],
    excludedRunbookIds: [],
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
});

// Bug: after giving an agent a role and saving, its Rules tab keeps the old grouping and the role's rules never show as "Via <role>". Tier: Medium (user flow).
test('attaching a role to an agent brings in that role’s rules', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  await user.click(await screen.findByRole('tab', { name: /Rules/ }));
  expect(screen.queryByText('Via engineering')).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Identity/ }));
  await user.type(screen.getByRole('combobox', { name: 'Roles' }), 'engin');
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(lastRequest(server.requests, 'PUT', '/agents/1')).toMatchObject({ roleIds: [10] }),
  );

  await user.click(screen.getByRole('tab', { name: /Rules/ }));
  await screen.findByText('Via engineering');
  const rules = screen.getByRole('table', { name: 'Rules' });
  expect(
    within(rules).getByRole('checkbox', { name: 'Exclude testing from this agent' }),
  ).toBeDefined();
});

// Bug: bulk edit writes on tick, sends a field nobody changed, or saves before the review shows each agent's changes. Tier: Medium (user flow writing to many agents at once).
test('bulk editing three agents stages changes, reviews them, then saves all at once', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents" />);

  await user.click(await screen.findByRole('button', { name: 'Select' }));
  for (const name of ['executor', 'recon', 'planner']) {
    await user.click(screen.getByRole('option', { name: new RegExp(name) }));
  }
  await screen.findByRole('heading', { name: 'Editing 3 agents' });
  await user.click(screen.getByRole('radio', { name: 'sonnet' }));
  await user.click(screen.getByRole('tab', { name: /Tools/ }));
  await user.click(screen.getByRole('checkbox', { name: 'Edit: 0 of 3 have it' }));
  expect(screen.getByRole('tab', { name: /Tools/ }).textContent).toContain('1');
  expect(server.requests.some((request) => request.method === 'PUT')).toBe(false);

  await user.click(screen.getByRole('button', { name: 'Review and save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save changes to 3 agents' });
  const executor = await within(dialog).findByRole('region', { name: 'executor' });
  expect(executor.textContent).toContain('opus → sonnet');
  expect(within(dialog).getByRole('region', { name: 'recon' }).textContent).not.toContain('→');
  await user.click(within(dialog).getByRole('button', { name: 'Save to 3 agents' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastRequest(server.requests, 'PUT', '/agents/bulk')).toEqual({
    agentIds: [1, 2, 3],
    changes: { defaultModel: 'sonnet', tools: { add: ['Edit'], remove: [] } },
  });
  expect(
    server.library.agents.every(
      (row) => row.defaultModel === 'sonnet' && row.tools.includes('Edit'),
    ),
  ).toBe(true);
});

// Bug: a role is deleted without its impact being shown, or without a second confirm. Tier: Medium (destructive user flow).
test('deleting a role shows what each agent loses, then asks to confirm', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=rules&id=101" />);

  await user.click(await screen.findByRole('combobox', { name: 'Roles' }));
  await user.click(screen.getByRole('button', { name: 'Delete role engineering' }));
  const impact = await screen.findByRole('dialog', { name: 'What deleting engineering changes' });
  const planner = await within(impact).findByRole('region', { name: 'planner' });
  expect(planner.textContent).toContain('testing');
  expect(server.requests.some((request) => request.method === 'DELETE')).toBe(false);

  await user.click(within(impact).getByRole('button', { name: 'Continue' }));
  const confirm = await screen.findByRole('dialog', { name: 'Delete the engineering role?' });
  await user.click(within(confirm).getByRole('button', { name: 'Delete engineering' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(
    server.requests.filter((request) => request.method === 'DELETE').map((request) => request.path),
  ).toEqual(['/roles/10']);
  await user.click(screen.getByRole('combobox', { name: 'Roles' }));
  expect(screen.queryByRole('option', { name: /engineering/ })).toBeNull();
});
