import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Acceptance checks the hub runs (modules/board/checks.ts, modules/checks/): taskChecks, the checks
 * that prove a card done, checkRuns, each time the hub ran them, and tasks.highRisk with its reason.
 *
 * taskChecks is one row per check, in id order: a `command` the hub runs in the card's project
 * workspace (`run`), or a `human` look the owner approves (`what`). setByKind and setByAgentId say
 * who wrote it (the planner at a plan's commit, a lead, or the owner); version counts its edits.
 *
 * checkRuns is one row per run of a card's command checks, holding what the run was fixed to when
 * it started and what it found:
 *  - projectId and checks: the card's project and its command checks (a JSON array of id, version
 *    and command) as they stood when the run started, which the run uses and nothing else;
 *  - tree: the git tree sha of the workspace the run checked, null until it is taken;
 *  - status: `running`, then `pass`, `fail`, or `error` when it could not run, with why in `error`;
 *  - results: one per command check (a JSON array: the check, its command, exit code, signal,
 *    whether it timed out, its duration and the tail of its merged output);
 *  - startedAt and finishedAt;
 *  - sessionId: the assignee's session that finished the card, which the card goes back to, nulled
 *    when that session goes.
 * The card's latest run is read by ("taskId", "id" DESC), the order of that read.
 *
 * Every key carries userId like the board's tables (migration 52), so a check or run can only name
 * its own user's card, agent, session and project. Deleting a card deletes its checks and runs;
 * deleting an agent, session or project nulls only that column.
 *
 * What the database refuses on its own: a kind, setByKind or status outside its list; a command
 * check without `run` or with `what`, and a human check the other way round; a setByAgentId on a
 * check not set by an agent; a running run with a finish time, or a finished one without; results
 * or checks that are not a JSON array; an error run without its reason, or a reason on any other
 * run; a high-risk reason on a card that is not high-risk.
 *
 * Adds two tables and two columns with constant defaults, so every card from before it reads as not
 * high-risk with no checks. The down drops them and destroys what they hold: every acceptance check,
 * every check run and its results, and every card's high-risk mark and reason. Code from before 66
 * reads none of it, so a rollback to that code goes through this down.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks"
       ADD COLUMN "highRisk" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN "highRiskReason" TEXT,
       ADD CONSTRAINT "tasks_highRisk_reason" CHECK ("highRisk" OR "highRiskReason" IS NULL)`,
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
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "checkRuns"`);
  await run(transaction, `DROP TABLE "taskChecks"`);
  await run(
    transaction,
    `ALTER TABLE "tasks"
       DROP CONSTRAINT "tasks_highRisk_reason",
       DROP COLUMN "highRiskReason",
       DROP COLUMN "highRisk"`,
  );
};
