import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';
import { applyVersioned, createPushQueues } from '@/lib/liveCache';

import type { Request } from '../../library/api/http';
import type { Note } from './types';

/*
 * The Notes page's cache. Every note, archived ones included, is one list (GET /notes?state=all):
 * the page filters it in the browser, so a note archived or restored elsewhere moves between the
 * views with no read. A note written anywhere (the owner's own save, an agent's tool, a 409's
 * `current`, a push) is laid over the list by `swapNote` under the shared version rule.
 */

export const notesKeys = {
  all: ['notes'] as const,
  /** Every note of the owner, live and archived (GET /notes?state=all). */
  list: ['notes', 'list'] as const,
  /** Every agent's always-on use in every project (GET /notes/budget/overview). */
  budget: ['notes', 'budget'] as const,
};

const LIST_READ = 'list';

/** The pushes that arrive while the list is being read wait here and are laid over its answer. */
const queues = createPushQueues<Note>();

const layNote = (list: Array<Note>, note: Note): Array<Note> =>
  applyVersioned(list, note, true) ?? list;

/**
 * Reads the whole list. A note pushed before the answer lands is laid over it, so an answer built
 * before the push never puts the older note back.
 */
export const loadNotes = async (client: QueryClient, request: Request): Promise<Array<Note>> =>
  queues.read(
    client,
    LIST_READ,
    async () => request<Array<Note>>('GET', '/notes?state=all'),
    layNote,
  );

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
