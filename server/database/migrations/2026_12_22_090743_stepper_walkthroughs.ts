import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sessionWalkthroughs" (
       "id" UUID PRIMARY KEY,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "sessionIds" UUID[] NOT NULL,
       "liveSessionId" UUID NOT NULL,
       "agentName" TEXT NOT NULL,
       "title" TEXT NOT NULL,
       "state" TEXT NOT NULL DEFAULT 'live',
       "endReason" TEXT,
       "waiting" BOOLEAN NOT NULL DEFAULT FALSE,
       "steps" JSONB NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "endedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "sessionWalkthroughs_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionWalkthroughs_state_check"
         CHECK ("state" IN ('live', 'finished', 'ended')),
       CONSTRAINT "sessionWalkthroughs_title_check" CHECK (char_length("title") BETWEEN 1 AND 200),
       CONSTRAINT "sessionWalkthroughs_steps_check" CHECK (jsonb_typeof("steps") = 'array'),
       CONSTRAINT "sessionWalkthroughs_sessionIds_check"
         CHECK ("sessionIds"[1] = "sessionId" AND "sessionIds"[array_upper("sessionIds", 1)] = "liveSessionId"),
       CONSTRAINT "sessionWalkthroughs_ended_check"
         CHECK (("state" = 'live') = ("endedAt" IS NULL)),
       CONSTRAINT "sessionWalkthroughs_waiting_check" CHECK (NOT "waiting" OR "state" = 'live')
     )`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "sessionWalkthroughs_one_live" ON "sessionWalkthroughs" ("liveSessionId")
       WHERE "state" = 'live'`,
  );
  await run(
    transaction,
    'CREATE INDEX "sessionWalkthroughs_sessionIds" ON "sessionWalkthroughs" USING GIN ("sessionIds")',
  );
  await run(
    transaction,
    `CREATE TABLE "walkthroughPresses" (
       "id" UUID PRIMARY KEY,
       "walkthroughId" UUID NOT NULL REFERENCES "sessionWalkthroughs" ("id") ON DELETE CASCADE,
       "sessionId" UUID NOT NULL,
       "stepKey" TEXT NOT NULL,
       "kind" TEXT NOT NULL,
       "answer" JSONB,
       "text" TEXT NOT NULL,
       "state" TEXT NOT NULL DEFAULT 'queued',
       "failure" TEXT,
       "messageId" UUID,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "deliveredAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "walkthroughPresses_kind_check"
         CHECK ("kind" IN ('done', 'skip', 'back', 'answer')),
       CONSTRAINT "walkthroughPresses_answer_check" CHECK (("kind" = 'answer') = ("answer" IS NOT NULL)),
       CONSTRAINT "walkthroughPresses_state_check"
         CHECK ("state" IN ('queued', 'delivered', 'failed')),
       CONSTRAINT "walkthroughPresses_failure_check"
         CHECK (("state" = 'failed') = ("failure" IS NOT NULL)),
       CONSTRAINT "walkthroughPresses_delivered_check"
         CHECK (("state" = 'delivered') = ("deliveredAt" IS NOT NULL))
     )`,
  );
  await run(
    transaction,
    'CREATE INDEX "walkthroughPresses_walkthrough" ON "walkthroughPresses" ("walkthroughId", "createdAt", "id")',
  );
  await run(
    transaction,
    `CREATE INDEX "walkthroughPresses_messageId" ON "walkthroughPresses" ("messageId")
       WHERE "messageId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "walkthroughPresses"');
  await run(transaction, 'DROP TABLE "sessionWalkthroughs"');
};
