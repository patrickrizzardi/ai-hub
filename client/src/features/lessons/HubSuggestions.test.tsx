import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { LessonsServer } from './testServer';
import { fakeLessonsServer, LessonsHarness } from './testServer';

afterEach(cleanup);

const suggestion = (id: number, over: Partial<HubSuggestionView>): HubSuggestionView => ({
  id,
  userId: 1,
  agentId: 1,
  sessionId: null,
  kind: 'toolDescription',
  title: `suggestion ${id}`,
  body: 'The description does not say a lesson cannot be edited.',
  targetTool: 'mcp__hub__record_lesson',
  status: 'open',
  statusReason: null,
  taskId: null,
  taskProjectId: null,
  version: 1,
  createdAt: '2026-11-05T16:41:00.000Z',
  updatedAt: '2026-11-05T16:41:00.000Z',
  ...over,
});

// Four suggestions reach the open page over its socket: two an agent just filed, one made into a
// card and one archived from another tab. The fake hub holds them too, so a move can be answered.
const arrive = async (server: LessonsServer): Promise<void> => {
  const rows = [
    suggestion(1, {
      title: 'record_lesson <b>misleads</b>',
      body: 'It never says <script>alert(1)</script> is refused.',
    }),
    suggestion(2, { kind: 'tool', title: 'A tool to list cards', targetTool: null }),
    suggestion(3, {
      kind: 'fix',
      title: 'Filed already',
      status: 'filed',
      taskId: 42,
      taskProjectId: 1,
      version: 2,
    }),
    suggestion(4, {
      kind: 'feature',
      title: 'Not wanted',
      status: 'archived',
      statusReason: 'The board does this',
      version: 2,
    }),
  ];
  for (const row of rows) {
    server.suggestions.set(row.id, row);
    await server.push({ type: 'rowUpdated', kind: 'hubSuggestion', row });
  }
};

// The receipts: the status regions with something in them. The app shell keeps an empty status
// region of its own (the Kill toast's), which is not one.
const receiptsOnScreen = (): Array<HTMLElement> =>
  screen.queryAllByRole('status').filter((region) => region.textContent !== '');

// The three counts on the status chips, as the owner reads them.
const counts = (filters: HTMLElement): Array<string | null> =>
  ['Open', 'Filed', 'Archived'].map(
    (name) => within(filters).getByRole('button', { name: new RegExp(name) }).textContent,
  );

// Medium tier (the Hub suggestions tab's flow), the network mocked at the HTTP boundary. Catches:
// the empty tab naming a tool name where plain words belong; an agent's pushed suggestion not
// reaching the list or the tab's count; Make a card… not preselecting the project named ai-hub, or
// sending a different project or version; a filed suggestion not leaving Open, or not linking its
// card; Archive going out without the reason it needs; a reopened suggestion not returning to Open;
// the agent's markup being rendered instead of shown as text.
test('reading the suggestions, making a card from one, archiving another, and reopening it', async () => {
  const server = fakeLessonsServer([], [], [], { suggestions: [] });
  const user = userEvent.setup();
  render(<LessonsHarness transport={server.transport} entry="/lessons?tab=suggestions" />);

  expect(await screen.findByText('No hub suggestions yet')).toBeTruthy();
  expect(screen.getByText(/An agent adds one/).textContent).not.toContain('suggest_hub_change');

  await arrive(server);
  const tab = within(screen.getByRole('tablist', { name: 'Lessons page' })).getByRole('tab', {
    name: /Hub suggestions/,
  });
  expect(tab.textContent).toContain('2');
  const filters = screen.getByRole('group', { name: 'Filter' });
  expect(counts(filters)).toEqual(['Open2', 'Filed1', 'Archived1']);

  // the agent's words are text: the tags show as typed and nothing is made of them
  const first = screen.getByRole('article', { name: 'record_lesson <b>misleads</b>' });
  expect(first.textContent).toContain('It never says <script>alert(1)</script> is refused.');
  expect(first.querySelector('h3 b, script')).toBeNull();
  expect(first.textContent).toContain('Tool description');
  expect(first.textContent).toContain('Suggested by executor');
  expect(screen.queryByText('Filed already')).toBeNull();

  // Make a card…: the project named ai-hub is already picked
  await user.click(within(first).getByRole('button', { name: 'Make a card…' }));
  expect(
    within(first).getByRole('combobox', { name: 'Project for the card' }).textContent,
  ).toContain('ai-hub');
  await user.click(within(first).getByRole('button', { name: 'Create card' }));
  expect(server.posted('/hub-suggestions/1/card')).toEqual({ version: 1, projectId: 1 });
  expect(screen.queryByRole('article', { name: 'record_lesson <b>misleads</b>' })).toBeNull();
  expect(counts(filters)).toEqual(['Open1', 'Filed2', 'Archived1']);

  // Archive…: nothing goes out until the reason is typed
  const second = screen.getByRole('article', { name: 'A tool to list cards' });
  await user.click(within(second).getByRole('button', { name: 'Archive…' }));
  const archive = within(second).getByRole('button', { name: 'Archive suggestion' });
  expect(archive.hasAttribute('disabled')).toBe(true);
  await user.type(within(second).getByRole('textbox'), 'Wanted on a card instead');
  await user.click(archive);
  expect(server.patched('/hub-suggestions/2')).toEqual({
    status: 'archived',
    version: 1,
    reason: 'Wanted on a card instead',
  });

  // Filed shows the card it became; Archived shows the reason and Reopen puts one back in Open
  await user.click(within(filters).getByRole('button', { name: /Filed/ }));
  const filed = screen.getByRole('article', { name: 'record_lesson <b>misleads</b>' });
  expect(within(filed).getByRole('link', { name: 'Card #501' }).getAttribute('href')).toBe(
    '/board?card=501',
  );
  expect(filed.textContent).toContain('on ai-hub');
  await user.click(within(filters).getByRole('button', { name: /Archived/ }));
  const notWanted = screen.getByRole('article', { name: 'Not wanted' });
  expect(notWanted.textContent).toContain('Archived: The board does this');
  await user.click(within(notWanted).getByRole('button', { name: 'Reopen' }));
  expect(server.patched('/hub-suggestions/4')).toEqual({ status: 'open', version: 2 });
  await user.click(within(filters).getByRole('button', { name: /Open/ }));
  expect(screen.getByRole('article', { name: 'Not wanted' })).toBeTruthy();
});

// Medium tier (the Hub suggestions tab's flow), the network mocked at the HTTP boundary. Catches:
// two panels open at once (opening Archive… on another card must close the Make a card… panel);
// a made or archived suggestion vanishing with no trace instead of a one-line receipt where its
// card was, or a Filed receipt that does not link the card it became; the receipts outliving the
// owner's visit to another tab.
test('one panel is open at a time, and a made or archived card leaves a receipt until the tab is left', async () => {
  const server = fakeLessonsServer([], [], [], { suggestions: [] });
  const user = userEvent.setup();
  render(<LessonsHarness transport={server.transport} entry="/lessons?tab=suggestions" />);
  await screen.findByText('No hub suggestions yet');
  await arrive(server);
  const first = screen.getByRole('article', { name: 'record_lesson <b>misleads</b>' });
  const second = screen.getByRole('article', { name: 'A tool to list cards' });

  await user.click(within(first).getByRole('button', { name: 'Make a card…' }));
  await user.click(within(second).getByRole('button', { name: 'Archive…' }));
  expect(within(first).queryByRole('combobox', { name: 'Project for the card' })).toBeNull();
  expect(within(second).getByRole('textbox')).toBeTruthy();

  // the card made from the first is a receipt in its place; the second is archived beside it
  await user.click(within(first).getByRole('button', { name: 'Make a card…' }));
  expect(within(second).queryByRole('textbox')).toBeNull();
  await user.click(within(first).getByRole('button', { name: 'Create card' }));
  const [receipt] = await waitFor(() => {
    const found = receiptsOnScreen();
    expect(found).toHaveLength(1);
    return found;
  });
  if (receipt === undefined) throw new Error('the made card left no receipt');
  expect(receipt.textContent).toContain('Card #501 on ai-hub');
  expect(within(receipt).getByRole('link', { name: /View/ }).getAttribute('href')).toBe(
    '/board?card=501',
  );
  await user.click(within(second).getByRole('button', { name: 'Archive…' }));
  await user.type(within(second).getByRole('textbox'), 'Wanted on a card instead');
  await user.click(within(second).getByRole('button', { name: 'Archive suggestion' }));
  await waitFor(() => {
    expect(receiptsOnScreen()).toHaveLength(2);
  });

  // another tab and back: the receipts are gone, and the two are no longer open
  const tabs = screen.getByRole('tablist', { name: 'Lessons page' });
  await user.click(within(tabs).getByRole('tab', { name: /Lessons/ }));
  await user.click(within(tabs).getByRole('tab', { name: /Hub suggestions/ }));
  expect(receiptsOnScreen()).toHaveLength(0);
  expect(screen.getByText('No open suggestions.')).toBeTruthy();
});
