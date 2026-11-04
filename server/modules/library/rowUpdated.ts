import type { RowUpdatedMessage } from '../../../shared/validation/RowUpdated';
import type { FlowMessage } from '../../../shared/validation/Socket';

/*
 * How a module tells a user's open clients that a row changed after the response that saved it
 * (shared/validation/RowUpdated.ts): a token count measured seconds after a save, a clone that
 * finished. A module calls publishRowUpdated and knows nothing of sockets; the transport sets the
 * publisher once when the app is built (transport/app.ts), which sends the message to the
 * owner's channel (transport/ws/sessions.ts). Until a publisher is set, which is every unit
 * that runs without the app, a publish is dropped. A flow (a hub message between two sessions,
 * shared/validation/Socket.ts) goes out on the same channel through publishFlow.
 *
 * A publish never throws: it comes after a write that has already happened, so a failed push must
 * not fail that work. The client reloads over GET on page load and after every reconnect
 * (.claude/rules/transport-and-state.md), so a dropped push is never a stale client for good.
 */

export type RowUpdatePublisher = (userId: number, message: RowUpdatedMessage | FlowMessage) => void;

let publisher: RowUpdatePublisher = () => undefined;

export const setRowUpdatePublisher = (next: RowUpdatePublisher): void => {
  publisher = next;
};

const publish = (userId: number, message: RowUpdatedMessage | FlowMessage): void => {
  try {
    publisher(userId, message);
  } catch (error) {
    console.error(`Publishing a ${message.type} message failed`, error);
  }
};

export const publishRowUpdated = (userId: number, message: RowUpdatedMessage): void => {
  publish(userId, message);
};

export const publishFlow = (userId: number, message: FlowMessage): void => {
  publish(userId, message);
};

/*
 * A row that is the hub's and not one user's (a service instance, the service settings) goes to
 * every signed-in client: the transport sets this publisher to the channel every connection joins
 * (transport/ws/sessions.ts HUB_CHANNEL). Dropped until it is set, and never throws, as above.
 */
export type HubRowUpdatePublisher = (message: RowUpdatedMessage) => void;

let hubPublisher: HubRowUpdatePublisher = () => undefined;

export const setHubRowUpdatePublisher = (next: HubRowUpdatePublisher): void => {
  hubPublisher = next;
};

export const publishHubRowUpdated = (message: RowUpdatedMessage): void => {
  try {
    hubPublisher(message);
  } catch (error) {
    console.error(`Publishing a hub-wide ${message.type} message failed`, error);
  }
};
