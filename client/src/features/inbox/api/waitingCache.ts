import type { QueryClient } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';

import { createPushQueues } from '@/lib/liveCache';

import { inboxKeys } from './cache';
import type { Answered, Outcome } from '../logic/waiting';
import { applyTask, applyToInbox, recordAnswer, sortWaiting } from '../logic/waiting';

/*
 * The waiting cards' cache. Two keys: the list (the query's own) and the cards answered this
 * session. Pushes that land while the list is being read are held by the shared live cache
 * (lib/liveCache.ts) and laid over the read's answer. The rules for what enters, leaves and
 * replaces are the pure functions in ../logic/waiting.ts.
 */

const queues = createPushQueues<TaskView>();

/** The one waiting list the Inbox reads; the key its pushes queue under. */
const listKey = 'waiting';

/** The cards answered this session; the Inbox page reads this key. */
export const answeredCards = (client: QueryClient): ReadonlyArray<Answered> =>
  client.getQueryData<Array<Answered>>(inboxKeys.answered) ?? [];

/**
 * Reads the waiting list: the answer with the pushes that landed meanwhile replayed over it. The
 * read is built before those pushes, so without this its answer would put the older list back.
 */
export const loadWaiting = async (
  client: QueryClient,
  fetch: () => Promise<Array<TaskView>>,
): Promise<Array<TaskView>> =>
  queues.read(
    client,
    listKey,
    async () => sortWaiting(await fetch()),
    (list, task) => applyTask(list, task),
  );

/**
 * A card written by anyone, applied to the waiting list and the answered cards. While the list is
 * being read the push is held as well, for the read's answer to be replayed against.
 */
export const applyPushedTask = (client: QueryClient, task: TaskView): void => {
  queues.offer(client, listKey, task);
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

/**
 * The owner's own answer: the card as the server holds it now leaves the list and joins Decided.
 * The answer goes through the same version rule as a push: one slower than a newer write to the
 * card (it was asked again meanwhile) changes nothing, so it cannot delete the newer waiting card;
 * the result says whether the answer was recorded.
 */
export const recordDecision = (
  client: QueryClient,
  decision: Omit<Answered, 'at' | 'outcome'> & { readonly outcome: Exclude<Outcome, 'moved'> },
): boolean => {
  const { current } = decision;
  // a read still out was built before this answer, so it is held for that read too
  queues.offer(client, listKey, current);
  const waiting = client.getQueryData<Array<TaskView>>(inboxKeys.waiting);
  const newer = waiting?.find((row) => row.id === current.id);
  if (newer !== undefined && newer.version > current.version) {
    return false;
  }
  if (waiting !== undefined) {
    client.setQueryData<Array<TaskView>>(inboxKeys.waiting, applyTask(waiting, current));
  }
  client.setQueryData<Array<Answered>>(
    inboxKeys.answered,
    recordAnswer(answeredCards(client), { ...decision, at: new Date().toISOString() }),
  );
  return true;
};
