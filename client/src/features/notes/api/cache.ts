import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';
import { applyVersioned, createPushQueues } from '@/lib/liveCache';
import { NOTE_PAGE_MAX } from '@shared/validation/Note';

import type { Request } from '../../library/api/http';
import type { Note, NotePage } from './types';

/*
 * The Notes page's cache. Every note, archived ones included, is one list (GET /notes?state=all,
 * read a page at a time by following `nextBefore`, as the secrets log does): the page filters it in
 * the browser, so a note archived or restored elsewhere moves between the
 * views with no read. A note written anywhere (the owner's own save, an agent's tool, a 409's
 * `current`, a push) is laid over the list by `swapNote` under the shared version rule.
 */

export const notesKeys = {
  all: ['notes'] as const,
  /** Every note of the owner, live and archived (GET /notes?state=all, every page). */
  list: ['notes', 'list'] as const,
  /** Every agent's always-on use in every project (GET /notes/budget/overview). */
  budget: ['notes', 'budget'] as const,
};

const LIST_READ = 'list';

/** The pushes that arrive while the list is being read wait here and are laid over its answer. */
const queues = createPushQueues<Note>();

const layNote = (list: Array<Note>, note: Note): Array<Note> =>
  applyVersioned(list, note, true) ?? list;

/** Reads every page of GET /notes?state=all, newest first, until `nextBefore` is null. */
const readEveryNote = async (request: Request): Promise<Array<Note>> => {
  const notes: Array<Note> = [];
  let before: number | null = null;
  do {
    const query = new URLSearchParams({ state: 'all', limit: String(NOTE_PAGE_MAX) });
    if (before !== null) {
      query.set('before', String(before));
    }
    const page: NotePage = await request<NotePage>('GET', `/notes?${query.toString()}`);
    for (const note of page.notes) {
      if (!Array.isArray(note.projectIds)) {
        throw new Error(
          `The server sent note ${note.id} without projectIds, so it is older than this page. Reload once the server has restarted.`,
        );
      }
    }
    notes.push(...page.notes);
    before = page.nextBefore;
  } while (before !== null);
  return notes;
};

/**
 * Reads the whole list. A note pushed before the answer lands is laid over it, so an answer built
 * before the push never puts the older note back.
 */
export const loadNotes = async (client: QueryClient, request: Request): Promise<Array<Note>> =>
  queues.read(client, LIST_READ, async () => readEveryNote(request), layNote);

/**
 * A note the hub wrote, from a push, a save's answer or a 409's `current`: laid over the list (a
 * note older than the one held is dropped), and the budget is read again, since a note's trigger,
 * sharing or archiving moves what every agent uses and the overview is computed by the hub.
 */
export const swapNote = (client: QueryClient, note: Note): void => {
  queues.offer(client, LIST_READ, note);
  client.setQueryData<Array<Note>>(notesKeys.list, (list) =>
    list === undefined ? undefined : layNote(list, note),
  );
  inBackground(client.invalidateQueries({ queryKey: notesKeys.budget }));
};
