import { sequelize } from '../../../database/models';
import { REACTION_COLUMNS, publishAll, reactionRows } from './store';
import type { ReactionRow } from './store';

const NOT_HELD = `NOT EXISTS (
  SELECT 1 FROM "heldMessages" AS "held"
  WHERE "held"."sessionId" = "sessionReactions"."sessionId"
    AND ("held"."id" = "sessionReactions"."messageId"
      OR "held"."carried" @> to_jsonb("sessionReactions"."messageId"::text))
)`;

const messageWrites = new Map<string, Promise<void>>();

const logWriteFailure = (what: string, error: unknown): void => {
  console.error(`Recording ${what} of a reaction failed`, error);
};

const recordMessage = (sql: string, reactionId: string, messageId: string, what: string): void => {
  const write = sequelize
    .query(sql, { bind: [reactionId, messageId] })
    .then(
      () => undefined,
      (error: unknown) => {
        logWriteFailure(what, error);
      },
    )
    .finally(() => {
      messageWrites.delete(messageId);
    });
  messageWrites.set(messageId, write);
};

export const recordAddMessage = (reactionId: string, messageId: string): void => {
  recordMessage(
    `UPDATE "sessionReactions" SET "messageId" = $2 WHERE "id" = $1`,
    reactionId,
    messageId,
    'the message that carried it',
  );
};

export const recordRemovalMessage = (reactionId: string, messageId: string): void => {
  recordMessage(
    `UPDATE "sessionReactions" SET "removalMessageId" = $2 WHERE "id" = $1`,
    reactionId,
    messageId,
    'the message that carried its removal',
  );
};

export const messageRecorded = async (messageId: string): Promise<void> => {
  await messageWrites.get(messageId);
};

const settled = async (rows: Promise<Array<ReactionRow>>): Promise<void> => {
  publishAll(await rows);
};

export const settleDelivered = async (messageId: string): Promise<void> => {
  await messageRecorded(messageId);
  await settled(
    reactionRows(
      `UPDATE "sessionReactions" SET "state" = 'delivered', "deliveredAt" = now()
        WHERE "messageId" = $1 AND "state" = 'queued'
       RETURNING ${REACTION_COLUMNS}`,
      [messageId],
    ),
  );
};

export const noteDelivered = (messageId: string): void => {
  settleDelivered(messageId).catch((error: unknown) => {
    console.error('Marking a reaction delivered failed', error);
  });
};

const failQueued = async (
  condition: string,
  bind: Array<unknown>,
  failure: string,
): Promise<void> => {
  await settled(
    reactionRows(
      `UPDATE "sessionReactions" SET "state" = 'failed', "failure" = $1
        WHERE "state" = 'queued' AND ${condition}
       RETURNING ${REACTION_COLUMNS}`,
      [failure, ...bind],
    ),
  );
};

const reported = (work: Promise<void>): void => {
  work.catch((error: unknown) => {
    console.error('Marking a reaction as not delivered failed', error);
  });
};

export const failQueuedAfterRunError = (sessionId: string, reason: string): void => {
  reported(
    failQueued(
      `"sessionId" = $2 AND "messageId" IS NOT NULL AND ${NOT_HELD}`,
      [sessionId],
      `The run failed before the agent read it: ${reason}`,
    ),
  );
};

export const failQueuedAfterDrop = (sessionId: string): void => {
  reported(
    failQueued(
      `"sessionId" = $2 AND "messageId" IS NOT NULL`,
      [sessionId],
      'The session was stopped before the agent read it.',
    ),
  );
};

export const failQueuedAfterStop = async (
  sessionId: string,
  messageIds: ReadonlyArray<string>,
): Promise<void> => {
  if (messageIds.length === 0) return;
  await failQueued(
    `"sessionId" = $2 AND "messageId" = ANY($3::uuid[])`,
    [sessionId, messageIds],
    'Stopped before the agent read it.',
  );
};

export const failQueuedAtStart = async (): Promise<number> => {
  const rows = await reactionRows(
    `UPDATE "sessionReactions" SET "state" = 'failed',
        "failure" = 'The hub restarted before the agent read it.'
      WHERE "state" = 'queued' AND ${NOT_HELD}
     RETURNING ${REACTION_COLUMNS}`,
    [],
  );
  publishAll(rows);
  return rows.length;
};
