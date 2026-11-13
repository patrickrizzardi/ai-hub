import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Server grants (server/modules/hostAccess/serverGrants.ts): the user's permission for one of their
 * agents to use one of their servers, at a level and for a time. Only a table and its indexes are
 * added; no existing row is read, rewritten or removed.
 *
 *  - level: 'observe' (the read-only server tools) or 'admin' (also the tool that runs commands).
 *  - until: how long it lasts. 'hours' ends at expiresAt, 'card' when the card taskId is done or
 *    cancelled, 'plan' when the plan planId is, and 'standing' only when revoked. The check
 *    constraint ties each kind to the columns it needs, so a grant that could never end (an hours
 *    grant with no date) or one tied to nothing cannot be stored. A grant is not removed by ending:
 *    revokedAt marks a revoke and the row stays as the record; whether a grant is active now is
 *    worked out on every call, never by a job.
 *  - serverId has no foreign key here: the servers table belongs to a later migration, and the card
 *    that merges the two adds the key (serverGrants.serverId) then. Until it exists, the module
 *    checks that the server is the user's before it writes.
 *
 * Keys carry userId like every key between owned rows, so a grant can only name its own user's
 * agent, card and plan, and the database refuses a row across users. Deleting an agent, a card or a
 * plan deletes the grants that name it. At most one grant per agent and server is unrevoked at a
 * time (the partial unique index).
 *
 * The down drops the table and with it every grant.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "serverGrants" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "agentId" BIGINT NOT NULL,
       "serverId" BIGINT NOT NULL,
       "level" TEXT NOT NULL DEFAULT 'observe',
       "until" TEXT NOT NULL,
       "expiresAt" TIMESTAMP WITH TIME ZONE,
       "taskId" BIGINT,
       "planId" BIGINT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "revokedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "serverGrants_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "serverGrants_level_check" CHECK ("level" IN ('observe', 'admin')),
       CONSTRAINT "serverGrants_until_check" CHECK ("until" IN ('hours', 'card', 'plan', 'standing')),
       CONSTRAINT "serverGrants_until_columns_check" CHECK (
         ("until" = 'hours' AND "expiresAt" IS NOT NULL AND "taskId" IS NULL AND "planId" IS NULL)
         OR ("until" = 'card' AND "expiresAt" IS NULL AND "taskId" IS NOT NULL AND "planId" IS NULL)
         OR ("until" = 'plan' AND "expiresAt" IS NULL AND "taskId" IS NULL AND "planId" IS NOT NULL)
         OR ("until" = 'standing' AND "expiresAt" IS NULL AND "taskId" IS NULL AND "planId" IS NULL)
       ),
       CONSTRAINT "serverGrants_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "serverGrants_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "serverGrants_plan_fkey" FOREIGN KEY ("planId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // one live grant per agent and server; also serves "this agent's grants" and the cascade from agents
  await run(
    transaction,
    `CREATE UNIQUE INDEX "serverGrants_live_key" ON "serverGrants" ("agentId", "serverId")
       WHERE "revokedAt" IS NULL`,
  );
  // "a user's grants" and the cascade from users
  await run(transaction, `CREATE INDEX "serverGrants_userId_idx" ON "serverGrants" ("userId")`);
  // the cascades from cards and plans
  await run(
    transaction,
    `CREATE INDEX "serverGrants_taskId_idx" ON "serverGrants" ("taskId") WHERE "taskId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "serverGrants_planId_idx" ON "serverGrants" ("planId") WHERE "planId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "serverGrants"`);
};
