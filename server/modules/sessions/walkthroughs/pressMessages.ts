import { recordMessage } from '../queuedDelivery';

export const recordPressMessage = (pressId: string, messageId: string): void => {
  recordMessage(
    `UPDATE "walkthroughPresses" SET "messageId" = $2 WHERE "id" = $1`,
    pressId,
    messageId,
    'the message that carried a walkthrough press',
  );
};
