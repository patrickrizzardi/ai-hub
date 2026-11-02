import type { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';

import { inboxKeys } from './cache';
import type { Answered, Outcome } from '../logic/waiting';
import { applyToInbox, recordAnswer, settleLoad } from '../logic/waiting';

/*
 * The waiting cards' cache. Three keys: the list (the query's own), the pushes queued while the
 * list's first read is in flight, and the cards answered this session. The rules for what enters,
 * leaves and replaces are the pure functions in ../logic/waiting.ts.
 */

const queuedPushes = (client: QueryClient): ReadonlyArray<TaskView> =>
  client.getQueryData<Array<TaskView>>(inboxKeys.waitingQueue) ?? [];

/** The cards answered this session; the Inbox page reads this key. */
export const answeredCards = (client: QueryClient): ReadonlyArray<Answered> =>
  client.getQueryData<Array<Answered>>(inboxKeys.answered) ?? [];

/**
 * What the waiting list's read resolves to: its answer with the pushes that landed meanwhile
 * replayed over it, and the queue emptied. The read is built before those pushes, so without this
 * its answer would put the older list back.
 */
export const settleWaitingRead = (
  client: QueryClient,
  fetched: Array<TaskView>,
): Array<TaskView> => {
  const queued = queuedPushes(client);
  client.setQueryData<Array<TaskView>>(inboxKeys.waitingQueue, []);
  return settleLoad(fetched, queued);
};

/**
 * A card written by anyone, applied to the waiting list and the answered cards. While the list is
 * being read (its first read, or one started after a gap) the push is queued as well, for the
 * read's answer to be replayed against.
 */
export const applyPushedTask = (client: QueryClient, task: TaskView): void => {
  const reading = client.isFetching({ queryKey: inboxKeys.waiting, exact: true }) > 0;
  if (reading) {
    client.setQueryData<Array<TaskView>>(inboxKeys.waitingQueue, [...queuedPushes(client), task]);
  }
  const held = client.getQueryData<Array<TaskView>>(inboxKeys.waiting);
  if (held === undefined) {
    return;
  }
  const next = applyToInbox(
    { waiting: held, answered: answeredCards(client) },
    task,
    new Date().toISOString(),
  );
  client.setQueryData<Array<TaskView>>(inboxKeys.waiting, next.waiting);
  client.setQueryData<Array<Answered>>(inboxKeys.answered, next.answered);
};

/** The owner's own answer: the card as the server holds it now leaves the list and joins Decided. */
export const recordDecision = (
  client: QueryClient,
  decision: Omit<Answered, 'at' | 'outcome'> & { readonly outcome: Exclude<Outcome, 'moved'> },
): void => {
  const waiting = client.getQueryData<Array<TaskView>>(inboxKeys.waiting) ?? [];
  client.setQueryData<Array<TaskView>>(
    inboxKeys.waiting,
    waiting.filter((row) => row.id !== decision.current.id),
  );
  client.setQueryData<Array<Answered>>(
    inboxKeys.answered,
    recordAnswer(answeredCards(client), { ...decision, at: new Date().toISOString() }),
  );
};
