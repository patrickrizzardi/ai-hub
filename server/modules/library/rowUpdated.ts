import type { RowUpdatedMessage } from '../../../shared/validation/RowUpdated';

/*
 * How a module tells a user's open clients that a row changed after the response that saved it
 * (shared/validation/RowUpdated.ts): a token count measured seconds after a save, a clone that
 * finished. A module calls publishRowUpdated and knows nothing of sockets; the transport sets the
 * publisher once when the app is built (transport/app.ts), which sends the message to the
 * owner's channel (transport/ws/sessions.ts). Until a publisher is set, which is every unit
 * that runs without the app, a publish is dropped.
 *
 * A publish never throws: it comes after a write that has already happened, so a failed push must
 * not fail that work. The client reloads over GET on page load and after every reconnect
 * (.claude/rules/transport-and-state.md), so a dropped push is never a stale client for good.
 */

export type RowUpdatePublisher = (userId: number, message: RowUpdatedMessage) => void;

let publisher: RowUpdatePublisher = () => undefined;

export const setRowUpdatePublisher = (next: RowUpdatePublisher): void => {
  publisher = next;
};

export const publishRowUpdated = (userId: number, message: RowUpdatedMessage): void => {
  try {
    publisher(userId, message);
  } catch (error) {
    console.error('Publishing a row update failed', error);
  }
};
