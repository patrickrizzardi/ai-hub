import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Server grants (server/modules/hostAccess/serverGrants.ts): the user's permission for one of their
 * agents to use one of their servers, at a level and for a time. Only a table, its indexes and two
 * triggers are added; no existing row is read, rewritten or removed.
 *
 *  - level: 'observe' (the read-only server tools) or 'admin' (also the tool that runs commands).
 *  - until: how long it lasts. 'hours' ends at expiresAt, 'card' when the card taskId is done or
 *    cancelled, 'plan' when the plan planId is, and 'standing' only when revoked. The check
 *    constraint ties each kind to the columns it needs, so a grant that could never end (an hours
 *    grant with no date) or one tied to nothing cannot be stored. A grant is not removed by ending:
 *    revokedAt marks a revoke and the row stays as the record; whether a grant is active now is
 *    worked out on every call, never by a job.
 *  - endedAt, endedStatus: when the grant's card or plan moved into done or cancelled, and which.
 *    The triggers below set them on that move and nothing clears them, so moving the card or plan
 *    back out (an owner's reopen, or a lead agent's board move) never brings the grant back: an
 *    end is final, like a revoke. A trigger rather than the board code, so no status path skips it.
 *  - serverId has no foreign key here: the servers table belongs to a later migration, and the card
 *    that merges the two adds the key (serverGrants.serverId) then. Until it exists, the module
 *    checks that the server is the user's before it writes.
 *
 * Keys carry userId like every key between owned rows, so a grant can only name its own user's
 * agent, card and plan, and the database refuses a row across users. Deleting an agent, a card or a
 * plan deletes the grants that name it. At most one grant per agent and server is unrevoked at a
 * time (the partial unique index).
 *
 * The down drops the triggers, then the table and with it every grant.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

// The tables whose move into done or cancelled ends a grant, the grant column naming their row, and
// the trigger function that records the end.
const ENDING_TABLES = [
  { table: 'tasks', column: 'taskId', triggerFunction: 'end_server_grants_of_task' },
  { table: 'boardPlans', column: 'planId', triggerFunction: 'end_server_grants_of_plan' },
] as const;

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
       "endedAt" TIMESTAMP WITH TIME ZONE,
       "endedStatus" TEXT,
       CONSTRAINT "serverGrants_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "serverGrants_level_check" CHECK ("level" IN ('observe', 'admin')),
       CONSTRAINT "serverGrants_until_check" CHECK ("until" IN ('hours', 'card', 'plan', 'standing')),
       CONSTRAINT "serverGrants_until_columns_check" CHECK (
         ("until" = 'hours' AND "expiresAt" IS NOT NULL AND "taskId" IS NULL AND "planId" IS NULL)
         OR ("until" = 'card' AND "expiresAt" IS NULL AND "taskId" IS NOT NULL AND "planId" IS NULL)
         OR ("until" = 'plan' AND "expiresAt" IS NULL AND "taskId" IS NULL AND "planId" IS NOT NULL)
         OR ("until" = 'standing' AND "expiresAt" IS NULL AND "taskId" IS NULL AND "planId" IS NULL)
       ),
       CONSTRAINT "serverGrants_ended_check" CHECK (
         ("endedAt" IS NULL AND "endedStatus" IS NULL)
         OR ("endedAt" IS NOT NULL AND "endedStatus" IN ('done', 'cancelled')
           AND "until" IN ('card', 'plan'))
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
  // a card's or plan's move into done or cancelled ends its grants for good (endedAt above)
  for (const { table, column, triggerFunction } of ENDING_TABLES) {
    await run(
      transaction,
      `CREATE FUNCTION ${triggerFunction}() RETURNS trigger AS $$
       BEGIN
         UPDATE "serverGrants" SET "endedAt" = now(), "endedStatus" = NEW."status"
          WHERE "${column}" = NEW."id" AND "userId" = NEW."userId" AND "endedAt" IS NULL;
         RETURN NULL;
       END;
       $$ LANGUAGE plpgsql`,
    );
    await run(
      transaction,
      `CREATE TRIGGER "${table}_end_server_grants" AFTER UPDATE OF "status" ON "${table}"
         FOR EACH ROW
         WHEN (NEW."status" IN ('done', 'cancelled') AND OLD."status" IS DISTINCT FROM NEW."status")
         EXECUTE FUNCTION ${triggerFunction}()`,
    );
  }
};

export const down = async (transaction: Transaction): Promise<void> => {
  for (const { table, triggerFunction } of ENDING_TABLES) {
    await run(transaction, `DROP TRIGGER "${table}_end_server_grants" ON "${table}"`);
    await run(transaction, `DROP FUNCTION ${triggerFunction}()`);
  }
  await run(transaction, `DROP TABLE "serverGrants"`);
};
