import type { QueryClient } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { notesKeys } from './api/cache';
import type { NotesServer } from './testServer';
import { confirmedDaysAgo, fakeNotesServer, makeNote, NotesHarness } from './testServer';

afterEach(cleanup);

type User = ReturnType<typeof userEvent.setup>;

const seed = (): Array<ReturnType<typeof makeNote>> => [
  makeNote(1, { title: 'Router lazy-loads pages', lastConfirmedAt: confirmedDaysAgo(120) }),
  makeNote(2, { title: 'Vite proxy strips /api', lastConfirmedAt: confirmedDaysAgo(5) }),
  makeNote(3, {
    agentId: 2,
    title: 'Relevance picker gives up',
    trigger: 'RELEVANCE',
    lastConfirmedAt: confirmedDaysAgo(30),
  }),
];

const rowTitles = (): Array<string> =>
  screen
    .getAllByRole('row')
    .map((row) => row.getAttribute('aria-label'))
    .filter((name): name is string => name !== null);

const inputValue = (name: string): string =>
  screen.getByRole<HTMLInputElement | HTMLTextAreaElement>('textbox', { name }).value;

const checkList = async (): Promise<void> => {
  await screen.findByRole('row', { name: 'Router lazy-loads pages' });
  expect(rowTitles()).toEqual([
    'Router lazy-loads pages',
    'Relevance picker gives up',
    'Vite proxy strips /api',
  ]);
  const flagged = screen.getByRole('row', { name: 'Router lazy-loads pages' });
  expect(within(flagged).getAllByText(/120 d · unconfirmed/).length).toBeGreaterThan(0);
  const fresh = screen.getByRole('row', { name: 'Vite proxy strips /api' });
  expect(within(fresh).queryByText(/unconfirmed/)).toBeNull();
};

const createNote = async (user: User, server: NotesServer): Promise<void> => {
  await user.click(screen.getByRole('button', { name: 'New note' }));
  const form = await screen.findByRole('complementary', { name: 'New note' });
  expect(within(form).queryByRole('alert')).toBeNull();
  await user.click(within(form).getByRole('button', { name: 'Create note' }));
  const summary = await within(form).findByRole('alert');
  expect(summary.textContent).toContain('4 things to fix');
  expect(within(form).getByText(/Finish the line after “Read when”/)).toBeDefined();
  expect(server.requests.some((request) => request.method === 'POST')).toBe(false);

  await user.click(within(form).getByRole('combobox', { name: 'Agent' }));
  await user.click(await screen.findByRole('option', { name: 'Backend Engineer' }));
  await user.type(within(form).getByRole('textbox', { name: 'Title' }), 'Dragonfly has no MODULE');
  // a paste that brings its own prefix does not double it
  await user.click(within(form).getByRole('textbox', { name: /Read when line/ }));
  await user.paste('Read when a cache command errors');
  await user.type(within(form).getByRole('textbox', { name: 'Body' }), 'Use the plain commands.');
  await user.click(within(form).getByRole('button', { name: 'Create note' }));
  await screen.findByText(/Created as version 1/);
  expect(server.requests.find((request) => request.method === 'POST')?.body).toMatchObject({
    agentId: 2,
    title: 'Dragonfly has no MODULE',
    readWhen: 'Read when a cache command errors',
  });
  await screen.findByRole('row', { name: 'Dragonfly has no MODULE' });
};

const editThroughConflict = async (
  user: User,
  server: NotesServer,
  client: QueryClient,
): Promise<void> => {
  await user.click(screen.getByRole('row', { name: 'Vite proxy strips /api' }));
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  const title = screen.getByRole('textbox', { name: 'Title' });
  await user.clear(title);
  await user.type(title, 'Vite proxy strips /api (mine)');
  // another writer changes the note, and a refetch brings it in: the draft is the owner's, so it stays
  server.change(2, { title: 'Vite proxy strips /api (theirs)', body: 'Their new body.' });
  await client.invalidateQueries({ queryKey: notesKeys.list });
  await screen.findByRole('row', { name: 'Vite proxy strips /api (theirs)' });
  expect(inputValue('Title')).toBe('Vite proxy strips /api (mine)');

  // saving from the old version is a 409: the draft is kept, Yours is picked, and the body only they changed arrives
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText(/This note changed since you opened it/);
  const titlePick = screen.getByRole('radiogroup', { name: 'Title' });
  const yours = within(titlePick).getByRole('radio', { name: 'Yours' }) as HTMLInputElement;
  expect(yours.checked).toBe(true);
  expect(inputValue('Title')).toBe('Vite proxy strips /api (mine)');
  expect(inputValue('Body')).toBe('Their new body.');
  await user.click(screen.getByRole('button', { name: 'Save as version 3' }));
  await screen.findByText(/Saved as version 3/);
  const saves = server.requests.filter((request) => request.method === 'PUT');
  expect(saves.at(-1)?.body).toMatchObject({ version: 2, title: 'Vite proxy strips /api (mine)' });
};

const archiveAndRestore = async (user: User): Promise<void> => {
  const mine = 'Vite proxy strips /api (mine)';
  // no confirmation: a notice with Undo
  await user.click(screen.getByRole('button', { name: 'Archive' }));
  await screen.findByText(/It reaches no session now/);
  expect(screen.queryByRole('row', { name: mine })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByRole('row', { name: mine });

  // archived again, it is restored from the Archived view
  await user.click(screen.getByRole('button', { name: 'Archive' }));
  await screen.findByText(/It reaches no session now/);
  await user.click(screen.getByRole('button', { name: /^Archived/ }));
  // the table and its folded line each carry the button; the browser shows one by the list's width
  const [restore] = await screen.findAllByRole('button', { name: `Restore ${mine}` });
  await user.click(restore ?? screen.getByRole('button', { name: 'Restore' }));
  await user.click(screen.getByRole('button', { name: /^Active/ }));
  await screen.findByRole('row', { name: mine });
};

// Medium tier (the Notes page's one user flow), the network mocked at the HTTP boundary. Catches:
// the list not opening on the notes that need a look (oldest confirmation first, flagged at 90
// days); a create that accepts a bare "Read when" or sends the line without its prefix; an edit
// whose draft is overwritten by a refetch; a 409 that loses what the owner typed, defaults to the
// other side, or saves from the old version; an archive that asks for confirmation or cannot be
// undone; an archived note that cannot be restored.
// Liveness timeout, 10x the 0.65 s run alone: a long four-phase flow, all rendering and typing, no waits.
test('the owner reads the list, creates a note, edits through a conflict, and archives and restores one', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeNotesServer(seed());
  const clients: Array<QueryClient> = [];
  render(<NotesHarness transport={server.transport} onClient={(made) => clients.push(made)} />);

  await checkList();
  await createNote(user, server);
  const [client] = clients;
  if (client === undefined) {
    throw new Error('The harness never handed over its query client');
  }
  await editThroughConflict(user, server, client);
  await archiveAndRestore(user);
}, 10_000);

// Medium tier. Catches: a failed background re-read of the list (the hub briefly down when the
// window regains focus) closing the open edit form, so the owner loses what they typed, and
// replacing the list they were using with "Couldn't load notes".
test('a failed re-read keeps the list and the open edit draft, and says it could not refresh', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeNotesServer(seed());
  const clients: Array<QueryClient> = [];
  render(<NotesHarness transport={server.transport} onClient={(made) => clients.push(made)} />);
  await checkList();
  const [client] = clients;
  if (client === undefined) {
    throw new Error('The harness never handed over its query client');
  }

  await user.click(screen.getByRole('row', { name: 'Vite proxy strips /api' }));
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  await user.type(screen.getByRole('textbox', { name: 'Title' }), ' (draft)');

  server.failNotes = true;
  await client.invalidateQueries({ queryKey: notesKeys.list });
  const notice = await screen.findByText(/Couldn’t refresh notes/);
  expect(inputValue('Title')).toBe('Vite proxy strips /api (draft)');
  expect(screen.getByRole('row', { name: 'Router lazy-loads pages' })).toBeDefined();

  // Try again reads the list, and the notice goes
  server.failNotes = false;
  await user.click(within(notice.closest('[role=alert]') as HTMLElement).getByRole('button'));
  await screen.findByRole('row', { name: 'Router lazy-loads pages' });
  expect(screen.queryByText(/Couldn’t refresh notes/)).toBeNull();
  expect(inputValue('Title')).toBe('Vite proxy strips /api (draft)');
}, 10_000);
