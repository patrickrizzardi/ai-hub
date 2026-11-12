/*
 * Serializes the writes that the always-on budget gates (sessions/hubNotes.ts): the budget check
 * is a read of the audience's stored header counts and the write that follows adds to them, so two
 * such writes at once would both read the use before either landed and could both pass. One lock
 * per user, because agents of one owner share budgets through role-shared and every-agent notes.
 *
 * In process only: the hub is one process, and every note tool call runs in it. O(1) time and
 * memory per call; a user's queue is dropped when it drains. `work` must not call withBudgetLock
 * for the same user (it would wait for itself).
 */

const queues = new Map<number, Promise<void>>();

export const withBudgetLock = async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
  const previous = queues.get(userId) ?? Promise.resolve();
  const run = previous.then(work);
  // the queue only orders: a failed run must not block the next one, and its error is `run`'s
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(userId, settled);
  try {
    return await run;
  } finally {
    if (queues.get(userId) === settled) queues.delete(userId);
  }
};
