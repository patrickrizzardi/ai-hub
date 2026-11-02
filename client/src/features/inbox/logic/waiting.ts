import type { TaskStatus, TaskView } from '@shared/validation/Board';

import { askedByName } from '../../board/logic/askedBy';

/*
 * The cards waiting on the owner (blocked with blockedBy 'patrick'), as the Inbox holds them. Pure
 * functions over a list, so the cache code around them stays thin.
 */

/** A card the owner must answer. */
export const isWaiting = (task: TaskView): boolean =>
  task.status === 'blocked' && task.blockedBy === 'patrick';

/** The order GET /board/waiting lists in: newest status change first, the later id first among equals. */
const newestFirst = (a: TaskView, b: TaskView): number =>
  Date.parse(b.statusChangedAt) - Date.parse(a.statusChangedAt) || b.id - a.id;

/**
 * A card written by anyone (a push, a move's answer, a 409's `current`) applied to the waiting
 * list: it enters when it is waiting, replaces its older self, and leaves when it is not. A row
 * older than the one held is dropped, so a late frame never undoes a newer write.
 */
export const applyTask = (list: ReadonlyArray<TaskView>, task: TaskView): Array<TaskView> => {
  const held = list.find((row) => row.id === task.id);
  if (held !== undefined && held.version > task.version) {
    return [...list];
  }
  const rest = list.filter((row) => row.id !== task.id);
  return isWaiting(task) ? [...rest, task].sort(newestFirst) : rest;
};

/**
 * The list a GET answered with, plus the pushes that landed while it was in flight, replayed in
 * arrival order. The answer was built before those pushes, so each one goes over it.
 */
export const settleLoad = (
  fetched: ReadonlyArray<TaskView>,
  queued: ReadonlyArray<TaskView>,
): Array<TaskView> => queued.reduce(applyTask, [...fetched].sort(newestFirst));

/** How a card the owner had in front of them was answered. */
export type Outcome = 'approved' | 'rejected' | 'moved';

/** A card that left the waiting list this session, kept for the Decided group. */
export interface Answered {
  /** The card as it was when it asked: its question and its blocked state, which the answer clears. */
  readonly asked: TaskView;
  /** The card as the hub holds it now. */
  readonly current: TaskView;
  readonly outcome: Outcome;
  /** The owner's note on a rejection. */
  readonly note: string | null;
  readonly at: string;
}

/** The answered cards with `entry` in place of the one for the same card, newest first. */
export const recordAnswer = (answered: ReadonlyArray<Answered>, entry: Answered): Array<Answered> =>
  [...answered.filter((held) => held.asked.id !== entry.asked.id), entry].sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at) || b.asked.id - a.asked.id,
  );

/**
 * A pushed or returned card applied to the list, and to the answered cards: a card that was
 * waiting and no longer is, with no decision of the owner's recorded for it, was answered somewhere
 * else (the board, another window), so it moves to Decided as "moved". A card that comes back
 * waiting leaves Decided.
 */
export const applyToInbox = (
  state: { readonly waiting: ReadonlyArray<TaskView>; readonly answered: ReadonlyArray<Answered> },
  task: TaskView,
  now: string,
): { waiting: Array<TaskView>; answered: Array<Answered> } => {
  const held = state.waiting.find((row) => row.id === task.id);
  const waiting = applyTask(state.waiting, task);
  const left = held !== undefined && !waiting.some((row) => row.id === task.id);
  if (left && held.version <= task.version) {
    return {
      waiting,
      answered: recordAnswer(state.answered, {
        asked: held,
        current: task,
        outcome: 'moved',
        note: null,
        at: now,
      }),
    };
  }
  if (isWaiting(task) && waiting.some((row) => row.id === task.id)) {
    return { waiting, answered: state.answered.filter((entry) => entry.asked.id !== task.id) };
  }
  return { waiting, answered: [...state.answered] };
};

const statusWords: Record<TaskStatus, string> = {
  backlog: 'Backlog',
  queued: 'Queued',
  inProgress: 'In progress',
  needsReview: 'Needs review',
  inReview: 'In review',
  blocked: 'Blocked',
  parked: 'Parked',
  done: 'Done',
  cancelled: 'Cancelled',
};

/** A status as the board words it. */
export const statusWord = (status: TaskStatus): string => statusWords[status];

/** The card's name in the Inbox: "#6". */
export const cardRef = (task: TaskView): string => `#${task.id}`;

/** Who asked: the one that blocked the card, which the board names for the block it shows too. */
export const askerName = askedByName;

/** A link on a card that opens in the browser, as opposed to a repo path the hub has no viewer for. */
export const isWebLink = (link: string): boolean => /^https:\/\//i.test(link);
