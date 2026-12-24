import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router';

import { inBackground } from '@/lib/background';
import { afterEach, expect, test } from 'bun:test';

import { fakeServer, LibraryHarness, makeLibrary } from './testServer';

const isPreview = (path: string): boolean => path.endsWith('/agents/bulk/preview');

afterEach(cleanup);

// Sets a text field to `text` in one paste event: a keystroke re-renders the whole editor, and these
// tests are about what a save sends, not about typing.
const fill = async (
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  text: string,
): Promise<void> => {
  await user.clear(field);
  await user.paste(text);
};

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
  await fill(user, name, 'executor-two');
  await fill(user, screen.getByRole('textbox', { name: 'Description' }), 'Runs one phase');
  await user.click(screen.getByRole('radio', { name: 'sonnet' }));
  expect(screen.getByText('Unsaved changes', { selector: 'footer *' })).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await screen.findByRole('heading', { name: 'executor-two' });
  expect(lastRequest(server.requests, 'PUT', '/agents/1')).toEqual({
    name: 'executor-two',
    description: 'Runs one phase',
    definition: 'You are executor.',
    defaultModel: 'sonnet',
    defaultEffort: 'high',
    tools: ['Read'],
    roleIds: [],
    ruleIds: [101],
    runbookIds: [],
    projectIds: [1],
    mcpServerIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    defaultWatch: 'task',
    boardScope: 'reach',
    boardGrants: [],
    boardAdmin: false,
    // no lens in the box is sent as null, which the server reads as no lens
    verifierLens: null,
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
});

// Bug: the owner unticks Read, which every agent holding a tool is always granted, so the box lies about what the run holds; a user ticks a line-granted hub tool the hub ignores, because the agent's Tools tab lets the box change; a save deletes a hub tool already stored on the agent; or an attach-granted hub tool is locked or dropped from the save, so the owner cannot give it. Tier: Medium (user flow).
test('line-granted hub tools show what the org lines grant, locked, and an attach-granted one is ticked like any tool', async () => {
  const user = userEvent.setup();
  const library = makeLibrary();
  const stored = library.agents.find((row) => row.id === 1);
  if (stored === undefined) {
    throw new Error('fixture agent 1 is missing');
  }
  stored.tools = ['Read', 'mcp__hub__stop_agent'];
  const server = fakeServer(library);
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  await user.click(await screen.findByRole('tab', { name: /Tools/ }));
  const granted = screen.getByRole('checkbox', { name: /Org Dispatch/ });
  const other = screen.getByRole('checkbox', { name: /Org Stop/ });
  // the row leads with the label and keeps the CLI name beside it, so a prompt's name still matches
  expect(screen.getByText('mcp__hub__dispatch_agent')).toBeDefined();
  expect(granted.getAttribute('aria-checked')).toBe('true');
  expect(other.getAttribute('aria-checked')).toBe('false');
  expect(granted.hasAttribute('disabled')).toBe(true);
  expect(other.hasAttribute('disabled')).toBe(true);
  expect(
    screen.getByRole('checkbox', { name: 'Attach all in Agent tools' }).hasAttribute('disabled'),
  ).toBe(true);

  const read = screen.getByRole('checkbox', { name: 'Detach Read' });
  expect(read.getAttribute('aria-checked')).toBe('true');
  expect(read.hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByRole('checkbox', { name: 'Attach Org View' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(lastRequest(server.requests, 'PUT', '/agents/1')).toBeDefined());
  expect(lastRequest(server.requests, 'PUT', '/agents/1')).toMatchObject({
    tools: ['Read', 'mcp__hub__view_org', 'mcp__hub__stop_agent'],
  });
});

// Bug: the Tools tab offers the propose_notes_cleanup box ticked-able, or tells the owner the org lines grant it, when only a notes cleanup session is served it. Tier: Low (the tip text and lock are data in existing components, named by the card).
test('propose_notes_cleanup is locked on the Tools tab and its tip names the cleanup session', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  await user.click(await screen.findByRole('tab', { name: /Tools/ }));
  const proposeCleanup = screen.getByRole('checkbox', { name: /Propose Notes Cleanup/ });
  expect(proposeCleanup.hasAttribute('disabled')).toBe(true);
  expect(proposeCleanup.getAttribute('aria-checked')).toBe('false');
  await user.hover(proposeCleanup);
  const tip = (await screen.findByRole('tooltip')).textContent;
  expect(tip).toContain('notes cleanup session');
  expect(tip).not.toContain('org lines');
});

// Bug: a grant, read access or default watch set on the Board tab is not part of the agent's draft, so Save drops it or the saved row is not swapped in. Tier: Medium (user flow).
test('board settings are edited on the Board tab and saved with the agent', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  // agent 2 has no Org Dispatch, so the Board tab warns that its default watch does nothing
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=2" />);

  await user.click(await screen.findByRole('tab', { name: /Board/ }));
  expect(screen.getByText(/is not ticked, so it never hands a card off/)).toBeDefined();
  await user.click(screen.getByRole('radio', { name: 'plan' }));
  await user.click(screen.getByRole('radio', { name: 'all' }));
  await user.click(screen.getByRole('checkbox', { name: 'Needs review' }));
  await user.click(screen.getByRole('checkbox', { name: 'In review' }));
  expect(screen.getByRole('tab', { name: /Board/ }).textContent).toContain('2');
  // the tools the grants hold show ticked and locked on the Tools tab before anything is saved
  await user.click(screen.getByRole('tab', { name: /Tools/ }));
  const move = screen.getByRole('checkbox', { name: /Board Move Task/ });
  expect(move.getAttribute('aria-checked')).toBe('true');
  expect(move.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('checkbox', { name: /Board Read Task/ }).hasAttribute('disabled')).toBe(
    true,
  );
  await user.hover(move);
  expect((await screen.findByRole('tooltip')).textContent).toContain(
    "Ticked by this agent's grants (Needs review, In review) on the Board tab",
  );
  await user.click(screen.getByRole('tab', { name: /Board/ }));
  expect(screen.getByText('2', { selector: 'b' }).parentElement?.textContent).toBe(
    '2 of 9 statuses granted',
  );
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(lastRequest(server.requests, 'PUT', '/agents/2')).toBeDefined());
  expect(lastRequest(server.requests, 'PUT', '/agents/2')).toMatchObject({
    defaultWatch: 'plan',
    boardScope: 'all',
    boardGrants: ['needsReview', 'inReview'],
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  expect(screen.getByRole('radio', { name: 'plan' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('checkbox', { name: 'In review' }).getAttribute('aria-checked')).toBe(
    'true',
  );
});

// Bug: a verifier lens the server refuses is sent instead of being held with the shared schema's
// message, or the lens is left out of the draft so Save drops it. Tier: Medium (user flow).
test('a verifier lens the schema refuses holds Save with its message; a fixed one saves', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(
    <LibraryHarness transport={server.transport} entry="/library?section=agents&id=2&tab=board" />,
  );

  const lens = await screen.findByRole('textbox', { name: 'Verifier lens' });
  // pasted, not typed: one input event each keeps the test well inside its second
  await user.click(lens);
  await user.paste('Docs Review');
  expect(screen.getByText(/A verifier lens is 1 to 40 lowercase letters/)).toBeDefined();
  expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  await user.clear(lens);
  await user.paste('docs');
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(lastRequest(server.requests, 'PUT', '/agents/2')).toBeDefined());
  expect(lastRequest(server.requests, 'PUT', '/agents/2')).toMatchObject({ verifierLens: 'docs' });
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

// Bug: the review keeps showing the previous staging's preview while the new one loads, so Save is live and saves what was not reviewed. Tier: Medium (user flow writing to many agents at once).
test('Save in the bulk review stays off until the preview is for the staging being saved', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  let previews = 0;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transport = {
    ...server.transport,
    // the second preview, for the second staged change, is slow
    fetch: async (input: string, init?: RequestInit): Promise<Response> => {
      if (isPreview(input) && (previews += 1) === 2) {
        await held;
      }
      return server.transport.fetch(input, init);
    },
  };
  render(<LibraryHarness transport={transport} entry="/library?section=agents" />);

  await user.click(await screen.findByRole('button', { name: 'Select' }));
  for (const name of ['executor', 'recon']) {
    await user.click(screen.getByRole('option', { name: new RegExp(name) }));
  }
  await user.click(await screen.findByRole('radio', { name: 'sonnet' }));
  await waitFor(() => expect(previews).toBe(1));
  await user.click(screen.getByRole('tab', { name: /Tools/ }));
  await user.click(screen.getByRole('checkbox', { name: 'Edit: 0 of 2 have it' }));
  await waitFor(() => expect(previews).toBe(2));

  await user.click(screen.getByRole('button', { name: 'Review and save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save changes to 2 agents' });
  const save = within(dialog).getByRole('button', { name: 'Save to 2 agents' });
  expect((save as HTMLButtonElement).disabled).toBe(true);

  release();
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
});

// Bug: a bulk save changes an agent while its single-agent draft is open, and the draft's full snapshot writes the old values back on Save. Tier: Medium (user flow; the data-loss is in the draft rebase, High tier, tested as a pure function).
test('a single-agent draft keeps its edits and takes what a bulk save changed', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  const name = await screen.findByRole('textbox', { name: 'Name' });
  await fill(user, name, 'executor-two');

  await user.click(screen.getByRole('button', { name: 'Select' }));
  for (const agent of ['executor', 'recon']) {
    await user.click(screen.getByRole('option', { name: new RegExp(agent) }));
  }
  await user.click(await screen.findByRole('radio', { name: 'sonnet' }));
  await user.click(screen.getByRole('button', { name: 'Review and save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save changes to 2 agents' });
  await within(dialog).findByRole('region', { name: 'executor' });
  await user.click(within(dialog).getByRole('button', { name: 'Save to 2 agents' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await user.click(screen.getByRole('button', { name: 'Done' }));
  await user.click(await screen.findByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(lastRequest(server.requests, 'PUT', '/agents/1')).toMatchObject({
      name: 'executor-two',
      defaultModel: 'sonnet',
    }),
  );
});

// Bug: on an empty database the Agents section offers no way to make an agent, and a delete is not behind a confirm or leaves the row on screen. Tier: Medium (user flow, destructive).
test('from an empty library, create an agent, then delete it through the confirm', async () => {
  const user = userEvent.setup();
  const empty = { ...makeLibrary(), agents: [], rules: [], runbooks: [], roles: [], projects: [] };
  const server = fakeServer(empty);
  render(<LibraryHarness transport={server.transport} entry="/library" />);

  const editor = await screen.findByRole('region', { name: 'Editor' });
  await within(editor).findByText('No agents yet');
  await user.click(within(editor).getByRole('button', { name: 'New agent' }));
  await fill(user, await screen.findByRole('textbox', { name: 'Name' }), 'scout');
  await user.click(screen.getByRole('button', { name: 'Create agent' }));

  await screen.findByRole('heading', { name: 'scout' });
  expect(lastRequest(server.requests, 'POST', '/agents')).toEqual({
    name: 'scout',
    description: null,
    definition: '',
    defaultModel: 'sonnet',
    defaultEffort: 'medium',
    tools: [],
    roleIds: [],
    ruleIds: [],
    runbookIds: [],
    projectIds: [],
    mcpServerIds: [],
    excludedRuleIds: [],
    excludedRunbookIds: [],
    defaultWatch: 'task',
    boardScope: 'reach',
  });
  expect(screen.getByRole('option', { name: /scout/ })).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Delete' }));
  const confirm = await screen.findByRole('dialog', { name: 'Delete the scout agent?' });
  expect(server.requests.some((request) => request.method === 'DELETE')).toBe(false);
  await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

  await within(await screen.findByRole('region', { name: 'Editor' })).findByText('No agents yet');
  expect(
    server.requests.filter((request) => request.method === 'DELETE').map((request) => request.path),
  ).toEqual(['/agents/1']);
  expect(screen.queryByRole('option', { name: /scout/ })).toBeNull();
  // the page moved off the agent before its detail was dropped: nothing re-reads a deleted row
  const deletedAt = server.requests.findIndex((request) => request.method === 'DELETE');
  expect(
    server.requests
      .slice(deletedAt)
      .some((request) => request.method === 'GET' && request.path === '/agents/1'),
  ).toBe(false);
});

// Bug: deleting a rule does not say how many agents lose it, or leaves it in the list and selected. Tier: Medium (destructive user flow).
test('deleting a rule says how many agents get it, then removes it and selects nothing', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=rules&id=101" />);

  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  const confirm = await screen.findByRole('dialog', { name: 'Delete the reporting rule?' });
  expect(confirm.textContent).toContain('1 agent gets this rule and will lose it');
  await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

  await screen.findByText('Pick a rule');
  expect(screen.queryByRole('option', { name: /reporting/ })).toBeNull();
  expect(
    server.requests.filter((request) => request.method === 'DELETE').map((request) => request.path),
  ).toEqual(['/rules/101']);
});

// Bug: a rule moved into a project is saved with its roles (the server refuses: a project rule
// takes none), or the refusal for a rule an agent still has by hand is swallowed or reworded; the
// moved rule shows no project in the list, or the Global filter still lists it. Tier: Medium (the
// editor's Project field flow, one happy path and the refusal a caller handles differently).
test('a rule moved into a project drops its roles, shows its project, and a refused move shows why', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=rules&id=101" />);
  const editor = await screen.findByRole('region', { name: 'Editor' });

  const moveTo = async (name: RegExp): Promise<void> => {
    await user.click(await within(editor).findByRole('combobox', { name: 'Project' }));
    await user.click(await screen.findByRole('option', { name }));
  };

  // reporting is on executor by hand: the server refuses, in its own words
  await moveTo(/ai-hub/);
  await user.click(within(editor).getByRole('button', { name: 'Save' }));
  expect((await within(editor).findByRole('alert')).textContent).toBe(
    'This rule is attached to or excluded by an agent. Detach it from them first: a project rule cannot be attached to or excluded from an agent.',
  );

  // testing comes through the engineering role: the move sends no roles, and the save swaps it in
  const rules = screen.getByRole('listbox', { name: 'Rules' });
  await user.click(within(rules).getByRole('option', { name: /testing/ }));
  await waitFor(() =>
    expect(within(editor).getByLabelText<HTMLInputElement>('Name').value).toBe('testing'),
  );
  expect(within(editor).getByRole('combobox', { name: 'Roles' })).toBeDefined();
  await moveTo(/ai-hub/);
  expect(within(editor).queryByRole('combobox', { name: 'Roles' })).toBeNull();
  expect(
    within(editor).getByText(/No roles: a project rule reaches every session in ai-hub/),
  ).toBeDefined();
  await user.click(within(editor).getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(lastRequest(server.requests, 'PUT', '/rules/100')).toBeDefined());
  expect(lastRequest(server.requests, 'PUT', '/rules/100')).toMatchObject({
    projectId: 1,
    roleIds: [],
  });
  await waitFor(() =>
    expect(within(rules).getByRole('option', { name: /testing/ }).textContent).toContain('ai-hub'),
  );

  await user.click(screen.getByRole('combobox', { name: 'Show rules from' }));
  await user.click(await screen.findByRole('option', { name: 'Global rules only' }));
  expect(within(rules).queryByRole('option', { name: /testing/ })).toBeNull();
  expect(within(rules).getByRole('option', { name: /reporting/ })).toBeDefined();
});

// Bug: a role can be made and deleted from the picker but never renamed, so a typo means delete and recreate. Tier: Medium (user flow).
test('renaming a role sends the new name and shows it in the picker', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=rules&id=101" />);

  await user.click(await screen.findByRole('combobox', { name: 'Roles' }));
  await user.click(screen.getByRole('button', { name: 'Rename role platform' }));
  const dialog = await screen.findByRole('dialog', { name: 'Rename the platform role' });
  const name = within(dialog).getByRole('textbox', { name: 'Name' });
  await fill(user, name, 'infrastructure');
  await user.click(within(dialog).getByRole('button', { name: 'Rename' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(lastRequest(server.requests, 'PUT', '/roles/11')).toEqual({ name: 'infrastructure' });
  await user.click(screen.getByRole('combobox', { name: 'Roles' }));
  expect(screen.getByRole('option', { name: /infrastructure/ })).toBeDefined();
});

// Bug: the sidebar cannot be ordered by tokens, or orders them as text so 980 lands above 1.9k. Tier: Medium (user flow; the ordering rule itself is tested in lib/sort).
test('the sidebar sorts agents by token count by value, high to low first, and reverses', async () => {
  const user = userEvent.setup();
  const library = makeLibrary();
  const sized = {
    ...library,
    agents: library.agents.map((row, index) => ({
      ...row,
      promptTokens: [980, 1900, 12][index] ?? 0,
    })),
  };
  render(
    <LibraryHarness transport={fakeServer(sized).transport} entry="/library?section=agents" />,
  );

  await screen.findByRole('option', { name: /executor/ });
  const order = (): Array<string> =>
    screen.getAllByRole('option').map((row) => row.textContent.split(/\d/)[0]?.trim() ?? '');
  expect(order()).toEqual(['executor', 'planner', 'recon']);

  const sort = screen.getByRole('table', { name: 'Sort agents' });
  await user.click(within(sort).getByRole('button', { name: /Tokens/ }));
  expect(order()).toEqual(['recon', 'executor', 'planner']);
  await user.click(within(sort).getByRole('button', { name: /Tokens/ }));
  expect(order()).toEqual(['planner', 'executor', 'recon']);
});

// Bug: ticking an agent on a runbook's panel attaches a rule with the runbook's id, or the runbook panel has no boxes at all. Tier: Medium (user flow writing an attachment).
test('ticking an agent on a runbook’s panel attaches that runbook to it', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=runbooks&id=200" />);

  await user.click(await screen.findByRole('checkbox', { name: 'Attach to recon' }));

  await waitFor(() =>
    expect(lastRequest(server.requests, 'PUT', '/agents/bulk')).toEqual({
      agentIds: [2],
      changes: { runbooks: { add: [200], remove: [] } },
    }),
  );
});

// Bug: bulk edit lists have no search, so one tool among dozens cannot be found; or a staged tick vanishes while it is filtered out. Tier: Medium (user flow writing to many agents at once).
test('bulk lists search, and a tick staged under a filter is still staged after clearing it', async () => {
  const user = userEvent.setup();
  render(<LibraryHarness transport={fakeServer().transport} entry="/library?section=agents" />);

  await user.click(await screen.findByRole('button', { name: 'Select' }));
  for (const name of ['executor', 'recon']) {
    await user.click(screen.getByRole('option', { name: new RegExp(name) }));
  }
  await user.click(await screen.findByRole('tab', { name: /Tools/ }));
  const search = screen.getByRole('searchbox', { name: 'Search tools' });
  await user.type(search, 'Edit');
  const tools = screen.getByRole('table', { name: 'Tools' });
  await user.click(within(tools).getByRole('checkbox', { name: 'Edit: 0 of 2 have it' }));
  expect(within(tools).queryByRole('checkbox', { name: /^Read:/ })).toBeNull();

  await user.clear(search);
  expect(within(tools).getByRole('checkbox', { name: /^Read:/ })).toBeDefined();
  expect(screen.getByRole('tab', { name: /Tools/ }).textContent).toContain('1');
});

// Bug: bulk edit of rules or runbooks writes on tick, sends anything beyond the staged roles (content, trigger), saves before the review says which agents a role joins to each item, or leaves the list showing the old roles. Tier: Medium (user flow writing to many rules or runbooks at once; the all-or-nothing write is High tier, tested at the endpoint).
test.each([
  {
    section: 'rules',
    kind: 'rule',
    names: ['testing', 'reporting'],
    joined: 'reporting',
    unchanged: 'testing',
    ids: [100, 101],
  },
  {
    section: 'runbooks',
    kind: 'runbook',
    names: ['release-checklist'],
    joined: 'release-checklist',
    unchanged: null,
    ids: [200],
  },
] as const)(
  'bulk editing $section stages roles, reviews who each joins, then saves them all at once',
  async ({ section, kind, names, joined, unchanged, ids }) => {
    const user = userEvent.setup();
    const server = fakeServer();
    render(<LibraryHarness transport={server.transport} entry={`/library?section=${section}`} />);

    await user.click(await screen.findByRole('button', { name: 'Select' }));
    for (const name of names) {
      await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
    }
    await screen.findByRole('heading', {
      name: `Editing ${names.length} ${kind}${names.length === 1 ? '' : 's'}`,
    });
    await user.type(
      screen.getByRole('combobox', { name: `Add a role to all ${names.length}` }),
      'engin',
    );
    await user.keyboard('{Enter}');
    expect(server.requests.some((request) => request.method === 'PUT')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Review and save' }));
    const dialog = await screen.findByRole('dialog', { name: /^Save roles to / });
    const item = await within(dialog).findByRole('region', { name: joined });
    // planner has the role, so adding it joins the item to planner
    await waitFor(() => expect(item.textContent).toContain('joins 1 agent'));
    expect(item.textContent).toContain('engineering');
    if (unchanged !== null) {
      expect(within(dialog).getByRole('region', { name: unchanged }).textContent).toContain(
        'No change',
      );
    }
    await user.click(within(dialog).getByRole('button', { name: /^Save to / }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(lastRequest(server.requests, 'PUT', `/${section}/bulk`)).toEqual({
      ids,
      roles: { add: [10], remove: [] },
    });
    expect(server.library[section].every((row) => row.roleIds.includes(10))).toBe(true);
  },
);

// Bug: agents ticked and staged in bulk edit follow a Back, Forward or deep-link move to Rules, where the same ids select rules and the staged changes apply to them (the section lives in the address, not only the tabs). Tier: Medium (user flow writing to many items at once).
test('moving to another section by address ends bulk edit and drops what was ticked and staged', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  const ToRules = (): ReactElement => {
    const navigate = useNavigate();
    return (
      <button
        type="button"
        onClick={() => inBackground(Promise.resolve(navigate('/library?section=rules')))}
      >
        Go to rules
      </button>
    );
  };
  render(
    <LibraryHarness transport={server.transport} entry="/library?section=agents">
      <ToRules />
    </LibraryHarness>,
  );

  await user.click(await screen.findByRole('button', { name: 'Select' }));
  await user.click(screen.getByRole('option', { name: /executor/ }));
  await user.click(screen.getByRole('option', { name: /recon/ }));
  await screen.findByRole('heading', { name: 'Editing 2 agents' });
  await user.click(screen.getByRole('radio', { name: 'sonnet' }));

  await user.click(screen.getByRole('button', { name: 'Go to rules' }));
  await screen.findByRole('option', { name: /testing/ });
  expect(screen.queryByRole('heading', { name: /^Editing / })).toBeNull();
  expect(screen.getByRole('button', { name: 'Select' }).getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('option', { selected: true })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Select' }));
  await screen.findByText('Select rules to edit together');
  expect(screen.queryByRole('button', { name: 'Review and save' })).toBeNull();
});

// Bug: the budget opens with every item expanded, reads every item's text up front with the agent, shows a CLI-owned item as an empty code block, or the entire-prompt dialog is out of order or takes the opener's focus with it. Tier: Medium (user flow).
test('the prompt budget opens item by item, reads the text on demand, and shows the whole prompt in a dialog', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  const items = await screen.findByRole('list', { name: 'Prompt budget items' });
  const bullets = within(items).getAllByRole('button');
  expect(bullets.map((bullet) => bullet.getAttribute('aria-expanded'))).toEqual([
    'false',
    'false',
    'false',
    'false',
    'false',
  ]);
  expect(server.requests.some((request) => request.path.endsWith('/prompt'))).toBe(false);

  await user.click(within(items).getByRole('button', { name: /^Agent definition/ }));
  const text = await screen.findByRole('region', { name: 'Agent definition text' });
  expect(text.textContent).toBe('<agent-definition>\nYou are executor.\n</agent-definition>');
  expect(screen.getByText(/Sent as written/).textContent).toBe('Sent as written · 400 tokens');

  const cli = within(items).getByRole('button', { name: /^Claude Code system line/ });
  expect(within(cli).getByText('CLI')).toBeDefined();
  await user.click(cli);
  expect(screen.getByText(/The CLI’s own system line/)).toBeDefined();
  expect(screen.queryByRole('region', { name: /Claude Code system line/ })).toBeNull();
  expect(
    within(items)
      .getByRole('button', { name: /^Agent definition/ })
      .getAttribute('aria-expanded'),
  ).toBe('true');

  const opener = screen.getByRole('button', { name: 'View entire prompt' });
  await user.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Entire prompt' });
  const labels = [
    'Tools',
    'Claude Code system line',
    'Agent definition',
    'Environment',
    'Hub tools',
  ];
  const order = (names: Array<string>): Array<number> =>
    names.map((name) => labels.findIndex((label) => name.includes(label)));
  const pieces = within(dialog).getByRole('list', { name: 'Pieces of the prompt' });
  expect(
    order(
      within(pieces)
        .getAllByRole('button')
        .map((piece) => piece.textContent),
    ),
  ).toEqual([0, 1, 2, 3, 4]);
  const reader = await within(dialog).findByRole('region', { name: 'Prompt text' });
  expect(
    order(
      within(reader)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ),
  ).toEqual([0, 1, 2, 3, 4]);
  expect(reader.textContent).toContain(
    '<agent-definition>\nYou are executor.\n</agent-definition>',
  );
  expect(within(dialog).getAllByText('not shown, owned by the CLI')).toHaveLength(2);
  const onDemandHeadings = within(reader)
    .getAllByRole('heading')
    .filter((heading) => heading.textContent.includes('On demand'));
  expect(onDemandHeadings.map((heading) => heading.textContent)).toEqual([
    expect.stringContaining('Hub tools'),
  ]);
  const onDemandPieces = within(pieces)
    .getAllByRole('button')
    .filter((piece) => piece.textContent.includes('On demand'));
  expect(onDemandPieces.map((piece) => piece.textContent)).toEqual([
    expect.stringContaining('Hub tools'),
  ]);

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

// Bug: an item opened before a save keeps the text it was read with, because the text is cached apart from the agent and nothing re-reads it when the agent changes. Tier: Medium (user flow).
test('an open item shows the new text once the agent is saved', async () => {
  const user = userEvent.setup();
  const server = fakeServer();
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=1" />);

  await user.click(await screen.findByRole('button', { name: /^Agent definition/ }));
  const before = await screen.findByRole('region', { name: 'Agent definition text' });
  expect(before.textContent).toContain('You are executor.');

  await fill(user, screen.getByRole('textbox', { name: 'Definition' }), 'You run one phase.');
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() =>
    expect(screen.getByRole('region', { name: 'Agent definition text' }).textContent).toContain(
      'You run one phase.',
    ),
  );
});
