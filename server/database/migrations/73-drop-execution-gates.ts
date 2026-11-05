import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Drops what the execution gates of migrations 62, 66 and 68 stored, now that nothing reads it:
 * acceptance checks are text on the card (tasks.exitTest) that leaders and fixers verify, nothing
 * runs them, a worker accepts a card with no backbrief and no leader wait, and a plan carries no
 * budget.
 *
 *  - from 68: the 'accept' session mode and sessions.awaitsAccept. A session in 'accept' becomes
 *    'work' first, so the mode check can go back to work, consult and brief (as migration 39 left
 *    it); such a session runs as every work session does. Then tasks.backbrief and its check go,
 *    with every card's stored backbrief. A card that was blocked waiting on its leader's answer to
 *    one stays blocked with the hub's reason, which reads as an ordinary blocked card.
 *  - from 66: the taskChecks and checkRuns tables, with every acceptance check and every check run
 *    and its results, and tasks.highRisk and highRiskReason with their check.
 *  - from 62: boardPlans.budgetMinutes and budgetCostUsd with their check, and every plan's budget.
 *
 * The down adds every column, table, index and check back as 62, 66 and 68 made them, empty: null or
 * the column's default on every row, no checks, no runs. What the up deleted cannot be recovered by
 * rolling back, and a session the up moved out of 'accept' stays in 'work'.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `UPDATE "sessions" SET "mode" = 'work' WHERE "mode" = 'accept'`);
  await run(
    transaction,
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief')),
       DROP COLUMN "awaitsAccept"`,
  );
  await run(transaction, `DROP TABLE "checkRuns"`);
  await run(transaction, `DROP TABLE "taskChecks"`);
  await run(
    transaction,
    `ALTER TABLE "tasks"
       DROP CONSTRAINT "tasks_backbrief_object",
       DROP COLUMN "backbrief",
       DROP CONSTRAINT "tasks_highRisk_reason",
       DROP COLUMN "highRiskReason",
       DROP COLUMN "highRisk"`,
  );
  await run(
    transaction,
    `ALTER TABLE "boardPlans"
       DROP CONSTRAINT "boardPlans_budget_check",
       DROP COLUMN "budgetMinutes",
       DROP COLUMN "budgetCostUsd"`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans"
       ADD COLUMN "budgetMinutes" INTEGER,
       ADD COLUMN "budgetCostUsd" NUMERIC,
       ADD CONSTRAINT "boardPlans_budget_check"
         CHECK ("budgetMinutes" >= 0 AND "budgetCostUsd" >= 0)`,
  );
  await run(
    transaction,
    `ALTER TABLE "tasks"
       ADD COLUMN "highRisk" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN "highRiskReason" TEXT,
       ADD CONSTRAINT "tasks_highRisk_reason" CHECK ("highRisk" OR "highRiskReason" IS NULL),
       ADD COLUMN "backbrief" JSONB,
       ADD CONSTRAINT "tasks_backbrief_object"
         CHECK ("backbrief" IS NULL OR jsonb_typeof("backbrief") = 'object')`,
  );
  await run(
    transaction,
    `CREATE TABLE "taskChecks" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "taskId" BIGINT NOT NULL,
       "kind" TEXT NOT NULL,
       "run" TEXT,
       "what" TEXT,
       "setByKind" TEXT NOT NULL,
       "setByAgentId" BIGINT,
       "version" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "taskChecks_kind_check" CHECK ("kind" IN ('command', 'human')),
       CONSTRAINT "taskChecks_kind_fields" CHECK (
         ("kind" = 'command' AND "run" IS NOT NULL AND "what" IS NULL)
         OR ("kind" = 'human' AND "what" IS NOT NULL AND "run" IS NULL)),
       CONSTRAINT "taskChecks_setByKind_check" CHECK ("setByKind" IN ('owner', 'agent', 'hub')),
       CONSTRAINT "taskChecks_setBy_agent" CHECK ("setByAgentId" IS NULL OR "setByKind" = 'agent'),
       CONSTRAINT "taskChecks_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "taskChecks_agent_fkey" FOREIGN KEY ("setByAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("setByAgentId") ON UPDATE CASCADE
     )`,
  );
  await run(transaction, `CREATE INDEX "taskChecks_taskId" ON "taskChecks" ("taskId", "id")`);
  await run(transaction, `CREATE INDEX "taskChecks_userId" ON "taskChecks" ("userId")`);
  await run(
    transaction,
    `CREATE INDEX "taskChecks_setByAgentId" ON "taskChecks" ("setByAgentId")
       WHERE "setByAgentId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE TABLE "checkRuns" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "taskId" BIGINT NOT NULL,
       "sessionId" UUID,
       "projectId" BIGINT,
       "checks" JSONB NOT NULL DEFAULT '[]',
       "tree" TEXT,
       "status" TEXT NOT NULL DEFAULT 'running',
       "results" JSONB NOT NULL DEFAULT '[]',
       "error" TEXT,
       "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "finishedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "checkRuns_status_check" CHECK ("status" IN ('running', 'pass', 'fail', 'error')),
       CONSTRAINT "checkRuns_finished" CHECK (("status" = 'running') = ("finishedAt" IS NULL)),
       CONSTRAINT "checkRuns_results_array" CHECK (jsonb_typeof("results") = 'array'),
       CONSTRAINT "checkRuns_checks_array" CHECK (jsonb_typeof("checks") = 'array'),
       CONSTRAINT "checkRuns_error" CHECK (("status" = 'error') = ("error" IS NOT NULL)),
       CONSTRAINT "checkRuns_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "checkRuns_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE,
       CONSTRAINT "checkRuns_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "checkRuns_taskId_latest" ON "checkRuns" ("taskId", "id" DESC)`,
  );
  await run(transaction, `CREATE INDEX "checkRuns_userId" ON "checkRuns" ("userId")`);
  await run(
    transaction,
    `CREATE INDEX "checkRuns_sessionId" ON "checkRuns" ("sessionId") WHERE "sessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "checkRuns_projectId" ON "checkRuns" ("projectId") WHERE "projectId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "checkRuns_running" ON "checkRuns" ("id") WHERE "status" = 'running'`,
  );
  await run(
    transaction,
    `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_mode_check",
       ADD CONSTRAINT "sessions_mode_check" CHECK ("mode" IN ('work', 'consult', 'brief', 'accept')),
       ADD COLUMN "awaitsAccept" BOOLEAN NOT NULL DEFAULT false`,
  );
};
