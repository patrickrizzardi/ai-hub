import type { RowUpdatedMessage } from '../../../shared/validation/RowUpdated';
import type { FlowMessage } from '../../../shared/validation/Socket';

export type RowUpdatePublisher = (userId: number, message: RowUpdatedMessage | FlowMessage) => void;

let publisher: RowUpdatePublisher = () => undefined;
let listening: (userId: number) => boolean = () => false;

export const setRowUpdatePublisher = (
  next: RowUpdatePublisher,
  audience: (userId: number) => boolean = () => true,
): void => {
  publisher = next;
  listening = audience;
};

export const hasListener = (userId: number): boolean => {
  try {
    return listening(userId);
  } catch (error) {
    console.error(`Checking whether user ${userId} has a client to push to failed`, error);
    return true;
  }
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

export type RowUpdatedKind = RowUpdatedMessage['kind'];

export type RowOfKind<KindName extends RowUpdatedKind> = Extract<
  RowUpdatedMessage,
  { kind: KindName }
>['row'];

export const publishRow = <KindName extends RowUpdatedKind>(
  userId: number,
  kind: KindName,
  row: RowOfKind<KindName>,
): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind, row } as Extract<
    RowUpdatedMessage,
    { kind: KindName }
  >);
};

export const publishFlow = (userId: number, message: FlowMessage): void => {
  publish(userId, message);
};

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
