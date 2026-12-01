/*
 * What happens after a proposal replaced a pending Library change request of the same job (a revision,
 * changePropose.ts): the authors of the replaced request are to be told which request took its place.
 * Sending is the sessions module's (sessions/changeDecisions.ts tellReplaced), which the library
 * module must not import (a cycle through the hub ops), so the transport sets the listener once when
 * the app is built (transport/app.ts), as for cardReturned.ts. Until one is set, which is every unit
 * that runs without the app, nobody is told. The listener's failure is never the proposer's: it
 * comes after the replacement was stored.
 */

export interface CardReplacedNotice {
  replacedId: number;
  byId: number;
  // each session that wrote to the replaced request, and whether what it wrote is still on the new one
  sessions: Array<{ sessionId: string; kept: boolean }>;
}

export type CardReplacedListener = (userId: number, notice: CardReplacedNotice) => Promise<void>;

let listener: CardReplacedListener = async () => Promise.resolve();

export const setCardReplacedListener = (next: CardReplacedListener): void => {
  listener = next;
};

export const cardReplaced = async (userId: number, notice: CardReplacedNotice): Promise<void> => {
  try {
    await listener(userId, notice);
  } catch (error) {
    console.error(
      `Telling the authors of change ${notice.replacedId} it was replaced failed`,
      error,
    );
  }
};
