import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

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
  await run(
    transaction,
    'CREATE INDEX "sessionReactions_session" ON "sessionReactions" ("sessionId", "createdAt", "id")',
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "sessionReactions_one_active" ON "sessionReactions"
       ("sessionId", "targetKind", "targetId", "emoji") WHERE "removedAt" IS NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "sessionReactions_messageId" ON "sessionReactions" ("messageId")
       WHERE "messageId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "sessionReactions"');
};
