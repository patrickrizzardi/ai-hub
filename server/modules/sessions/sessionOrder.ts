import { keyedQueue } from './keyedQueue';
import { holdSession } from './turns';

// Each session's messages, one after another in the order they arrived, keyed by user and session.
const sessionQueue = keyedQueue<string>();

export const deliveriesInFlight = (): Array<Promise<void>> => sessionQueue.all();

/*
 * Runs `work` once every earlier message of the session has been handed over, so a slow pick for
 * one message cannot let the next overtake it. Called before the first await of a dispatch, so
 * the order is the order the messages arrived in. A message that fails does not hold up the next.
 * The session counts as busy (turns.ts holdSession) from here until `work` settles. Ids are uuids,
 * stored lowercase, so the lowercased id is the one the turns are kept under.
 */
export const inSessionOrder = async <T>(
  userId: number,
  sessionId: string,
  work: () => Promise<T>,
): Promise<T> => {
  const key = `${userId}:${sessionId.toLowerCase()}`;
  const release = holdSession(sessionId.toLowerCase());
  const result = sessionQueue.run(key, work);
  result.then(release, release);
  return result;
};
