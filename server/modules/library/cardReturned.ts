/*
 * What happens after a proposal found the item's pending request no longer applies to the item: the
 * request was marked and sits with its authors, and the sessions of those authors are to be sent it
 * back. Sending is the sessions module's (sessions/changeDecisions.ts askAuthorsToRedo), which the
 * library module must not import (a cycle through the hub ops), so the transport sets the listener
 * once when the app is built (transport/app.ts), as it does the row publisher (rowUpdated.ts).
 * Until one is set, which is every unit that runs without the app, nobody is sent anything. The
 * listener's failure is never the proposer's: it comes after the request was marked.
 */

export type CardReturnedListener = (userId: number, changeId: number) => Promise<void>;

let listener: CardReturnedListener = async () => Promise.resolve();

export const setCardReturnedListener = (next: CardReturnedListener): void => {
  listener = next;
};

export const cardReturned = async (userId: number, changeId: number): Promise<void> => {
  try {
    await listener(userId, changeId);
  } catch (error) {
    console.error(`Sending change ${changeId} back to its authors failed`, error);
  }
};
