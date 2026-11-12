import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import { applyRowUpdated } from '../../library/api/cache';
import type { Request } from '../../library/api/http';
import { readRowUpdated } from '../../library/api/rowUpdated';
import { aNote } from '../testFixtures';
import { loadNotes, notesKeys, swapNote } from './cache';
import type { Note } from './types';

const frameOf = (note: Note): string =>
  JSON.stringify({ type: 'rowUpdated', kind: 'note', row: note });

// Bug: a note frame is dropped at the socket because its three note-only times (expiresAt,
// lastConfirmedAt, archivedAt) are not revived before the schema check, so an agent's note never
// appears on the page without a reload. Tier: Medium (untrusted input at the socket boundary).
test('a pushed note frame is read, whatever its times hold, and a malformed one is not', () => {
  const note = aNote({
    expiresAt: '2026-12-01T00:00:00.000Z',
    archivedAt: '2026-11-02T10:00:00.000Z',
  });
  expect(readRowUpdated(frameOf(note))).toEqual({ type: 'rowUpdated', kind: 'note', row: note });
  expect(readRowUpdated(frameOf(aNote()))).not.toBeNull();
  expect(readRowUpdated(frameOf({ ...note, lastConfirmedAt: 'yesterday' }))).toBeNull();
});

// Bug: a push lands in the library socket's cache but never reaches the notes list (the library
// held a no-op for notes), or an older copy of a note replaces a newer one, or the budget is not
// re-read after a note moves. Tier: High (the version rule every live list runs on).
test('a pushed note is laid over the list when newer, dropped when older, and re-reads the budget', async () => {
  const client = new QueryClient();
  client.setQueryData<Array<Note>>(notesKeys.list, [aNote({ id: 1, version: 2, title: 'Held' })]);
  client.setQueryData(notesKeys.budget, []);

  await applyRowUpdated(client, {
    type: 'rowUpdated',
    kind: 'note',
    row: aNote({ id: 1, version: 3, title: 'Newer' }),
  });
  expect(client.getQueryData<Array<Note>>(notesKeys.list)?.[0]?.title).toBe('Newer');
  expect(client.getQueryState(notesKeys.budget)?.isInvalidated).toBe(true);

  swapNote(client, aNote({ id: 1, version: 1, title: 'Older' }));
  expect(client.getQueryData<Array<Note>>(notesKeys.list)?.[0]?.title).toBe('Newer');
});

// Bug: a push that arrives while the list is being read is lost, because the answer was built
// before it and replaces it. Tier: High (the race the shared queue exists to close).
test('a note pushed during a read is laid over that read’s answer', async () => {
  const client = new QueryClient();
  let answer: (notes: Array<Note>) => void = () => undefined;
  const request = (async () =>
    new Promise<Array<Note>>((resolve) => {
      answer = resolve;
    })) as unknown as Request;
  const reading = loadNotes(client, request);
  swapNote(client, aNote({ id: 1, version: 2, title: 'Pushed mid-read' }));
  answer([aNote({ id: 1, version: 1, title: 'From the answer' })]);
  expect((await reading)[0]?.title).toBe('Pushed mid-read');
});
