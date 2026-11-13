import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Hub suggestions (shared/validation/HubSuggestion.ts, modules/board/hubSuggestions.ts): what an
 * owner's agents say the hub itself needs, a missing tool, a badly worded tool description, a
 * feature or a fix, one row each, for the owner to read on the Lessons page's Hub suggestions tab.
 * Kept apart from `lessons`, which are about a plan's review and move through a lead's approval.
 *
 * hubSuggestions: `userId` is the owner. `agentId` is the agent that filed it and `sessionId` the
 * session it filed it in; both are nulled when that agent or session is deleted and the suggestion
 * stays, since the owner may not have read it yet. `kind` is tool (a missing tool), toolDescription
 * (a badly worded tool description), feature, fix or other. `targetTool` is the hub tool a tool or
 * toolDescription suggestion is about, null when it names none. `status` is open, filed (the owner
 * made a card from it; `taskId` is that card, nulled if the card is deleted) or archived, and an
 * archived row carries its reason in `statusReason`, which the database insists on. `version` is
 * the optimistic version the owner's PATCH and card route carry.
 *
 * Only adds: one table and its indexes. The down drops it, and every suggestion with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "hubSuggestions" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "agentId" BIGINT,
       "sessionId" UUID,
       "kind" TEXT NOT NULL,
       "title" TEXT NOT NULL,
       "body" TEXT NOT NULL,
       "targetTool" TEXT,
       "status" TEXT NOT NULL DEFAULT 'open',
       "statusReason" TEXT,
       "taskId" BIGINT,
       "version" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "hubSuggestions_kind_check" CHECK (
         "kind" IN ('tool', 'toolDescription', 'feature', 'fix', 'other')),
       CONSTRAINT "hubSuggestions_status_check" CHECK (
         "status" IN ('open', 'filed', 'archived')),
       CONSTRAINT "hubSuggestions_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
       CONSTRAINT "hubSuggestions_body_check" CHECK (char_length("body") BETWEEN 1 AND 4000),
       CONSTRAINT "hubSuggestions_version_check" CHECK ("version" >= 1),
       CONSTRAINT "hubSuggestions_archived_reason" CHECK (
         "status" <> 'archived' OR ("statusReason" IS NOT NULL AND "statusReason" <> '')),
       CONSTRAINT "hubSuggestions_task_filed" CHECK ("taskId" IS NULL OR "status" = 'filed'),
       CONSTRAINT "hubSuggestions_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "hubSuggestions_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("agentId") ON UPDATE CASCADE,
       CONSTRAINT "hubSuggestions_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE,
       CONSTRAINT "hubSuggestions_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE SET NULL ("taskId") ON UPDATE CASCADE
     )`,
  );
  // the owner's list by status, and the cascade from users
  await run(
    transaction,
    `CREATE INDEX "hubSuggestions_userId_status" ON "hubSuggestions" ("userId", "status")`,
  );
  // serve the SET NULL when an agent, a session or a card is deleted
  await run(
    transaction,
    `CREATE INDEX "hubSuggestions_agentId" ON "hubSuggestions" ("agentId")
       WHERE "agentId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "hubSuggestions_sessionId" ON "hubSuggestions" ("sessionId")
       WHERE "sessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "hubSuggestions_taskId" ON "hubSuggestions" ("taskId")
       WHERE "taskId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "hubSuggestions"');
};
