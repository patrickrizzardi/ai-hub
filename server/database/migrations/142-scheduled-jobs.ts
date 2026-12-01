import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Scheduled agent starts (card #451; modules/scheduler, shared/validation/Scheduler.ts). Two tables
 * are added; no existing row is read, rewritten or removed.
 *
 * scheduledJobs: what the owner set up. `schedule` is one JSON value whose `kind` says its shape
 * (shared/utils/schedule.ts), `timeZone` the IANA zone its wall-clock times are read in, and
 * `nextRunAt` the next due time the sweep acts on (null when the job is off, or a once job has
 * fired). A job belongs to the owner's agent and project (composite keys, so both are the owner's);
 * deleting either deletes the job, and the job's runs stay in History (approved frame 12).
 *
 * scheduledRuns: one row per due time the sweep acted on, or per Run now. The run keeps its own
 * copy of the job's name, agent name and project name (`jobName`, `agentName`, `projectName`,
 * written when the run is made), so a run whose job is gone still reads properly; `jobId` is then
 * null (ON DELETE SET NULL on the jobId column only: userId is NOT NULL and stays, and a null
 * jobId is not checked by the key). Its own key to users takes the runs with the owner, which the
 * job's cascade used to. `status` is 'ran' (a
 * session was, or will be, started: startedAt and sessionId stay null while it waits for a place),
 * 'skipped' (the job's previous run was still going; blockedByRunId names it) or 'missed' (the hub
 * was down). A skipped or missed row is settled when written. A ran row is settled (settledAt) once
 * no session of its dispatch tree is running; outcome, assumptions, the tree totals and the Inbox
 * state are written then. `inboxState` is null for a run that never reached the Inbox, 'open' while
 * it waits for the owner, 'read' once the owner marked it.
 *
 * The down drops both tables, with the history in them; both are new here, so no earlier data is
 * lost by it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "scheduledJobs" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "name" TEXT NOT NULL CHECK (length("name") BETWEEN 1 AND 120),
       "agentId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "brief" TEXT NOT NULL CHECK (length("brief") >= 1),
       "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
       "schedule" JSONB NOT NULL CHECK ("schedule"->>'kind' IN
         ('once', 'hourly', 'everyNHours', 'daily', 'weekly', 'monthly', 'cron')),
       "timeZone" TEXT NOT NULL,
       "nextRunAt" TIMESTAMP WITH TIME ZONE,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "scheduledJobs_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "scheduledJobs_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "scheduledJobs_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // the sweep's read: the enabled jobs that are due
  await run(
    transaction,
    `CREATE INDEX "scheduledJobs_due_idx" ON "scheduledJobs" ("nextRunAt")
       WHERE "enabled" AND "nextRunAt" IS NOT NULL`,
  );
  await run(transaction, `CREATE INDEX "scheduledJobs_userId_idx" ON "scheduledJobs" ("userId")`);
  // serve the cascades from agents and projects
  await run(transaction, `CREATE INDEX "scheduledJobs_agentId_idx" ON "scheduledJobs" ("agentId")`);
  await run(
    transaction,
    `CREATE INDEX "scheduledJobs_projectId_idx" ON "scheduledJobs" ("projectId")
       WHERE "projectId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE TABLE "scheduledRuns" (
       "id" BIGSERIAL PRIMARY KEY,
       "jobId" BIGINT,
       "userId" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "jobName" TEXT NOT NULL CHECK (length("jobName") >= 1),
       "agentName" TEXT NOT NULL,
       "projectName" TEXT,
       "dueAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "manual" BOOLEAN NOT NULL DEFAULT FALSE,
       "status" TEXT NOT NULL CHECK ("status" IN ('ran', 'skipped', 'missed')),
       "startedAt" TIMESTAMP WITH TIME ZONE,
       "sessionId" UUID,
       "settledAt" TIMESTAMP WITH TIME ZONE,
       "outcome" TEXT CHECK ("outcome" IN
         ('nothingFound', 'reportedFindings', 'madeChanges', 'unreported', 'failed')),
       "assumptions" JSONB NOT NULL DEFAULT '[]'::jsonb,
       "reply" TEXT,
       "error" TEXT,
       "agentCount" INTEGER CHECK ("agentCount" >= 0),
       "totalTokens" BIGINT CHECK ("totalTokens" >= 0),
       "costMicros" BIGINT CHECK ("costMicros" >= 0),
       "peakContextTokens" INTEGER CHECK ("peakContextTokens" >= 0),
       "peakContextWindow" INTEGER CHECK ("peakContextWindow" > 0),
       "peakContextAgentName" TEXT,
       "blockedByRunId" BIGINT REFERENCES "scheduledRuns" ("id") ON DELETE SET NULL,
       "inboxState" TEXT CHECK ("inboxState" IN ('open', 'read')),
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "scheduledRuns_job_fkey" FOREIGN KEY ("jobId", "userId")
         REFERENCES "scheduledJobs" ("id", "userId") ON DELETE SET NULL ("jobId") ON UPDATE CASCADE,
       CONSTRAINT "scheduledRuns_skipped_missed_check" CHECK (
         "status" = 'ran' OR ("startedAt" IS NULL AND "sessionId" IS NULL AND "outcome" IS NULL
           AND "settledAt" IS NOT NULL AND "inboxState" IS NULL)
       ),
       CONSTRAINT "scheduledRuns_settled_outcome_check" CHECK (
         "status" <> 'ran' OR "settledAt" IS NULL OR "outcome" IS NOT NULL
       ),
       CONSTRAINT "scheduledRuns_inbox_outcome_check" CHECK (
         "inboxState" IS NULL OR "outcome" IN ('reportedFindings', 'madeChanges', 'unreported', 'failed')
       )
     )`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "scheduledRuns_sessionId_key" ON "scheduledRuns" ("sessionId")
       WHERE "sessionId" IS NOT NULL`,
  );
  // a job's history, newest first, and the key's action when a job is deleted
  await run(
    transaction,
    `CREATE INDEX "scheduledRuns_jobId_dueAt_idx" ON "scheduledRuns" ("jobId", "dueAt" DESC)
       WHERE "jobId" IS NOT NULL`,
  );
  // the owner's History (every run, newest first) and the cascade from users
  await run(
    transaction,
    `CREATE INDEX "scheduledRuns_userId_id_idx" ON "scheduledRuns" ("userId", "id" DESC)`,
  );
  // the sweep's reads: runs waiting for a place or for their tree to go idle
  await run(
    transaction,
    `CREATE INDEX "scheduledRuns_unsettled_idx" ON "scheduledRuns" ("userId", "id")
       WHERE "status" = 'ran' AND "settledAt" IS NULL`,
  );
  // the Inbox's list
  await run(
    transaction,
    `CREATE INDEX "scheduledRuns_inbox_idx" ON "scheduledRuns" ("userId", "settledAt" DESC)
       WHERE "inboxState" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "scheduledRuns_blockedByRunId_idx" ON "scheduledRuns" ("blockedByRunId")
       WHERE "blockedByRunId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "scheduledRuns"`);
  await run(transaction, `DROP TABLE "scheduledJobs"`);
};
