import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeNotesServer, makeNote, NotesHarness } from './testServer';

afterEach(cleanup);

// four always-on notes of the Frontend Engineer in ai-hub: 4 x 30 = 120 tokens
const seed = (): Array<ReturnType<typeof makeNote>> =>
  [1, 2, 3, 4].map((id) => makeNote(id, { projectId: 5, title: `Always-on note ${id}` }));

const requestsTo = (
  server: ReturnType<typeof fakeNotesServer>,
  method: string,
  path: string,
): Array<unknown> =>
  server.requests
    .filter((request) => request.method === method && request.path === path)
    .map((request) => request.body);

// Medium tier (the Budget tab's one user flow), the network mocked at the HTTP boundary. Catches:
// a banner that shows with no one over, or does not go once an override lifts the budget; an
// override sent without the 1 to 200,000 check; an override that is saved but leaves the use rows
// and the "N over" on the tab as they were; Remove that does not send null; an Off budget that
// still draws a line, a banner or an "over" count.
test('the owner sees who is over, saves and removes a project override, and turns the budget off', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeNotesServer(seed(), { hubBudget: 100 });
  render(<NotesHarness transport={server.transport} />);

  // over on the Notes tab: the banner names the agent and where, and the tab counts it
  await screen.findByText(/is over its always-on budget in ai-hub by/);
  expect(screen.getByText(/Every note still\s+loads/)).toBeDefined();
  await user.click(screen.getByRole('tab', { name: /Budget.*1 over/ }));

  const row = await screen.findByRole('row', { name: 'Frontend Engineer' });
  expect(within(row).getByText('Over by 20')).toBeDefined();
  expect(
    within(row).getByRole('img', { name: '4 always-on notes, 120 of 100 tokens' }),
  ).toBeDefined();

  // an override outside 1 to 200,000 is refused before it is sent
  await user.click(screen.getByRole('button', { name: 'Add a project override' }));
  await user.click(screen.getByRole('combobox', { name: 'Project for the override' }));
  await user.click(await screen.findByRole('option', { name: 'ai-hub' }));
  await user.type(screen.getByRole('textbox', { name: 'Budget' }), '250000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'whole number from 1 to 200,000',
  );
  expect(requestsTo(server, 'PUT', '/notes/budget/projects/5')).toEqual([]);

  // a valid one is saved, and the rows, the banner and the tab follow the hub's new numbers
  await user.clear(screen.getByRole('textbox', { name: 'Budget' }));
  await user.type(screen.getByRole('textbox', { name: 'Budget' }), '200');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await within(await screen.findByRole('row', { name: 'Frontend Engineer' })).findByText('80 left');
  expect(requestsTo(server, 'PUT', '/notes/budget/projects/5')).toEqual([{ tokens: 200 }]);
  expect(screen.queryByText(/is over its always-on budget/)).toBeNull();
  expect(screen.getByRole('tab', { name: 'Budget' })).toBeDefined();

  // Remove sends null, and the hub-wide budget applies again
  await user.click(screen.getByRole('button', { name: 'Remove the ai-hub override' }));
  await screen.findByText(/is over its always-on budget in ai-hub by/);
  expect(requestsTo(server, 'PUT', '/notes/budget/projects/5')).toEqual([
    { tokens: 200 },
    { tokens: null },
  ]);

  // Off is no limit: no line on the strip, no banner, nobody over
  await user.click(screen.getByRole('button', { name: 'Edit Always-on note budget' }));
  await user.click(screen.getByRole('radio', { name: 'Off' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const strip = await screen.findByRole('img', {
    name: '4 always-on notes, 120 tokens, no budget',
  });
  expect(strip.querySelector('[data-budget]')).toBeNull();
  expect(screen.queryByText(/is over its always-on budget/)).toBeNull();
  expect(
    within(screen.getByRole('row', { name: 'Frontend Engineer' })).getByText('No limit'),
  ).toBeDefined();
});

// Medium tier. Catches: the Notes tab's over-budget banner drawing nothing when the overview cannot
// be read, so an agent over its budget goes unannounced; a Try again that does not read it again.
test('the Notes tab says the budget could not be checked, and Try again brings the banner back', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeNotesServer(seed(), { hubBudget: 100 });
  server.failOverview = true;
  render(<NotesHarness transport={server.transport} />);

  const notice = await screen.findByRole('alert');
  expect(notice.textContent).toContain('Couldn’t check the always-on budget');
  expect(screen.queryByText(/is over its always-on budget/)).toBeNull();

  server.failOverview = false;
  await user.click(within(notice).getByRole('button', { name: 'Try again' }));
  await screen.findByText(/is over its always-on budget in ai-hub by/);
  expect(screen.queryByText(/Couldn’t check the always-on budget/)).toBeNull();
});

// Medium tier. Catches: an override editor that opens, or closes, with focus lost to the page; a project override that cannot be set to Off from the Notes page, an Off
// override sent as anything but 0, or one the page does not honour (the banner and "over" count
// staying on in a project whose own budget is Off), or an Off override that cannot be edited back.
test('the owner sets a project override to Off, and the project has no limit', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeNotesServer(seed(), { hubBudget: 100 });
  render(<NotesHarness transport={server.transport} />);

  await screen.findByText(/is over its always-on budget in ai-hub by/);
  await user.click(screen.getByRole('tab', { name: /Budget.*1 over/ }));
  await user.click(screen.getByRole('button', { name: 'Add a project override' }));
  // the editor opens with focus in it, not lost to the page
  expect(document.activeElement).toBe(
    screen.getByRole('combobox', { name: 'Project for the override' }),
  );
  await user.click(screen.getByRole('combobox', { name: 'Project for the override' }));
  await user.click(await screen.findByRole('option', { name: 'ai-hub' }));
  await user.click(screen.getByRole('radio', { name: 'Off' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await within(await screen.findByRole('row', { name: 'Frontend Engineer' })).findByText(
    'No limit',
  );
  expect(requestsTo(server, 'PUT', '/notes/budget/projects/5')).toEqual([{ tokens: 0 }]);
  expect(screen.queryByText(/is over its always-on budget/)).toBeNull();

  // editing the Off override opens it on Off, with focus in the editor, and On with a number saves that number
  await user.click(screen.getByRole('button', { name: 'Edit the ai-hub override' }));
  expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true');
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Off' }));
  await user.click(screen.getByRole('radio', { name: 'On' }));
  await user.type(screen.getByRole('textbox', { name: 'Budget' }), '200');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await within(await screen.findByRole('row', { name: 'Frontend Engineer' })).findByText('80 left');
  expect(requestsTo(server, 'PUT', '/notes/budget/projects/5')).toEqual([
    { tokens: 0 },
    { tokens: 200 },
  ]);
  // the editor has closed, and focus is back on the Edit button that opened it
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Edit the ai-hub override' }),
  );
});
