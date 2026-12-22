import { recordMessage } from '../queuedDelivery';

export const recordAddMessage = (reactionId: string, messageId: string): void => {
  recordMessage(
    `UPDATE "sessionReactions" SET "messageId" = $2 WHERE "id" = $1`,
    reactionId,
    messageId,
    'the message that carried a reaction',
  );
};

export const recordRemovalMessage = (reactionId: string, messageId: string): void => {
  recordMessage(
    `UPDATE "sessionReactions" SET "removalMessageId" = $2 WHERE "id" = $1`,
    reactionId,
    messageId,
    'the message that carried a reaction removal',
  );
};
