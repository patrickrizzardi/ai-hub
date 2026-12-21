import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The owner's reactions to what an agent said in a session (shared/validation/Reaction.ts;
 * modules/reactions).
 *
 * sessionReactions: one reaction. `userId` is the session's owner, held to it by the
 * (sessionId, userId) key of sessions, so a reaction can never sit in one user's session as
 * another's. `targetKind` is what it was put on (an assistant message, or an image or file the agent
 * shared) and `targetId` its id there; `quote` is the scrubbed start of that target, as the agent
 * was shown it. `state` is queued until the agent read the message that carried the reaction,
 * then delivered, or failed with its `failure` text; `failure` is set exactly when it failed, and
 * `deliveredAt` exactly when it was delivered. `messageId` is the hand-over message that carried the
 * add and `removalMessageId` the one that carried the removal. A removed reaction stays as a row
 * (`removedAt`), so the transcript can still place the messages that carried it. A target has one
 * active reaction per emoji (the partial unique index).
 *
 * Deleting a session deletes its reactions.
 *
 * Only adds: one table and its indexes. The down drops it, and every reaction with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sessionReactions" (
       "id" UUID PRIMARY KEY,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "targetKind" TEXT NOT NULL,
       "targetId" UUID NOT NULL,
       "emoji" TEXT NOT NULL,
       "quote" TEXT NOT NULL,
       "state" TEXT NOT NULL DEFAULT 'queued',
       "failure" TEXT,
       "messageId" UUID,
       "removalMessageId" UUID,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "deliveredAt" TIMESTAMP WITH TIME ZONE,
       "removedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "sessionReactions_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionReactions_targetKind_check"
         CHECK ("targetKind" IN ('message', 'image', 'file')),
       CONSTRAINT "sessionReactions_state_check"
         CHECK ("state" IN ('queued', 'delivered', 'failed')),
       CONSTRAINT "sessionReactions_emoji_check" CHECK (char_length("emoji") BETWEEN 1 AND 20),
       CONSTRAINT "sessionReactions_quote_check" CHECK (char_length("quote") <= 201),
       CONSTRAINT "sessionReactions_failure_check"
         CHECK (("state" = 'failed') = ("failure" IS NOT NULL)),
       CONSTRAINT "sessionReactions_delivered_check"
         CHECK (("state" = 'delivered') = ("deliveredAt" IS NOT NULL))
     )`,
  );
  // a session's reactions, oldest first (GET /sessions/:id/reactions)
  await run(
    transaction,
    'CREATE INDEX "sessionReactions_session" ON "sessionReactions" ("sessionId", "createdAt", "id")',
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "sessionReactions_one_active" ON "sessionReactions"
       ("sessionId", "targetKind", "targetId", "emoji") WHERE "removedAt" IS NULL`,
  );
  // the reactions a delivered message settles (modules/reactions/delivery.ts)
  await run(
    transaction,
    `CREATE INDEX "sessionReactions_messageId" ON "sessionReactions" ("messageId")
       WHERE "messageId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "sessionReactions"');
};
