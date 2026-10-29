import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * One row per model call the hub makes on a user's behalf outside an agent's own turn, starting
 * with the relevance picker (`purpose` 'relevance', modules/relevance/). Written for every call,
 * also one that timed out or failed, with the usage columns null when the call reported none. It
 * never holds the message the call was about.
 *
 * `estimatedUsd` is the SDK's `total_cost_usd`: an estimate from a price table bundled with the
 * SDK, not a bill. The token columns are what the API reported.
 *
 * Owned by its user like a session: the composite keys carry userId, so the agent and the session
 * must be that user's (targets: agents_id_userId_key of migration 5, sessions_id_userId_key of
 * migration 19). Deleting the agent or the session nulls only its own column, so the history of
 * what the user spent stays; deleting the user deletes it.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "modelCalls" (
       "id" BIGSERIAL PRIMARY KEY,
       "purpose" TEXT NOT NULL,
       "userId" BIGINT NOT NULL,
       "agentId" BIGINT,
       "sessionId" UUID,
       "model" TEXT NOT NULL,
       "outcome" TEXT NOT NULL CHECK ("outcome" IN ('ok', 'timeout', 'error')),
       "timeoutMs" INTEGER NOT NULL,
       "latencyMs" INTEGER NOT NULL,
       "inputTokens" INTEGER,
       "cacheWriteTokens" INTEGER,
       "cacheReadTokens" INTEGER,
       "outputTokens" INTEGER,
       "estimatedUsd" NUMERIC(12, 6),
       "ruleCount" INTEGER NOT NULL,
       "pickedRuleIds" BIGINT[] NOT NULL DEFAULT '{}',
       "injectedRuleIds" BIGINT[] NOT NULL DEFAULT '{}',
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "modelCalls_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "modelCalls_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("agentId") ON UPDATE CASCADE,
       CONSTRAINT "modelCalls_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE
     )`,
    { transaction },
  );
  // Serves "this user's calls since a date" (the summary) and the cascade from users.
  await sequelize.query(
    `CREATE INDEX "modelCalls_userId_createdAt" ON "modelCalls" ("userId", "createdAt")`,
    { transaction },
  );
  // Serve the SET NULL when an agent or a session is deleted.
  await sequelize.query(`CREATE INDEX "modelCalls_agentId" ON "modelCalls" ("agentId")`, {
    transaction,
  });
  await sequelize.query(`CREATE INDEX "modelCalls_sessionId" ON "modelCalls" ("sessionId")`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "modelCalls"', { transaction });
};
