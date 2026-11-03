import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Guided planning sessions (shared/validation/PlanSession.ts, server/modules/planning/): the state
 * of one agent's walk through the planning questions, kept in the database so a plan can span
 * sessions and every answer keeps its time.
 *
 * planSessions is one row per guided session, owned by its user like the board's rows. agentId is
 * the agent that runs it (only that agent's runs may continue it), sessionId the run that opened
 * it, planId the plan row once one exists, taskId the card it made when routing ended at "just a
 * card". Each carries userId in its key, so a session can only name its own user's agent, run, plan
 * or card, and deleting any of them nulls only that column: the session and its answers stay as
 * the record of how the plan was made. `sequence` and `routedTo` name entries of the shared
 * sequence and route lists (shared/planning/), checked in code, since sequences are added as data.
 * `version` is bumped by every write, each made under a lock on the row.
 *
 * planAnswers is one row per question a session reached: the answer as JSON (null while deferred
 * without one), answered, deferred or reopened, why it was reopened (note), when it was first
 * answered or deferred (answeredAt) and when it last changed (revisedAt). A session's answers go
 * with it.
 *
 * What the database refuses on its own: a status outside its list; an answered row with no answer;
 * a revision dated before the first answer.
 *
 * The down drops both tables, and with them every guided session and answer written since.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "planSessions" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "agentId" BIGINT,
       "sessionId" UUID,
       "planId" BIGINT,
       "taskId" BIGINT,
       "sequence" TEXT NOT NULL,
       "status" TEXT NOT NULL DEFAULT 'open',
       "routedTo" TEXT,
       "version" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "planSessions_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "planSessions_status_check" CHECK (
         "status" IN ('open', 'awaiting', 'committed', 'abandoned')),
       CONSTRAINT "planSessions_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "planSessions_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("agentId") ON UPDATE CASCADE,
       CONSTRAINT "planSessions_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE,
       CONSTRAINT "planSessions_plan_fkey" FOREIGN KEY ("planId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE SET NULL ("planId") ON UPDATE CASCADE,
       CONSTRAINT "planSessions_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE SET NULL ("taskId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "planSessions_userId_agentId_status" ON "planSessions" ("userId", "agentId", "status")`,
  );
  await run(
    transaction,
    `CREATE INDEX "planSessions_sessionId" ON "planSessions" ("sessionId")
       WHERE "sessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "planSessions_planId" ON "planSessions" ("planId") WHERE "planId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "planSessions_taskId" ON "planSessions" ("taskId") WHERE "taskId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "planAnswers" (
       "planSessionId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "questionKey" TEXT NOT NULL,
       "answer" JSONB,
       "status" TEXT NOT NULL,
       "note" TEXT,
       "answeredAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "revisedAt" TIMESTAMP WITH TIME ZONE,
       PRIMARY KEY ("planSessionId", "questionKey"),
       CONSTRAINT "planAnswers_status_check" CHECK (
         "status" IN ('answered', 'deferred', 'reopened')),
       CONSTRAINT "planAnswers_answered_has_answer" CHECK (
         "status" <> 'answered' OR "answer" IS NOT NULL),
       CONSTRAINT "planAnswers_revised_after" CHECK ("revisedAt" >= "answeredAt"),
       CONSTRAINT "planAnswers_session_fkey" FOREIGN KEY ("planSessionId", "userId")
         REFERENCES "planSessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "planAnswers"`);
  await run(transaction, `DROP TABLE "planSessions"`);
};
