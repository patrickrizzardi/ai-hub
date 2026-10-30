import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * One row per run of a session (shared/validation/Run.ts), so what a session is doing and how its
 * last run ended outlive the hub process. Until now a run's state lived in process memory
 * (modules/sessions/turns.ts) and its outcome only in the events and the dispatcher's report, so a
 * restart forgot both and every session read as idle with no history.
 *
 * The row is written when the run starts and closed once when it ends (modules/sessions/runLog.ts);
 * the checks below hold an open row to having no outcome, error or reply, a closed one to having an
 * outcome and a reply, and an error to a failed run only. The hub closes every row still open when
 * it starts, as failed, since a restart has killed whatever run it described.
 *
 * Size: one row per run, which is one message to an agent's closing reply, so a busy day of agent
 * work writes hundreds and a year tens of thousands. A row is a few ids and timestamps plus the
 * closing reply, capped at 32,000 characters; replies are usually a short checklist of a few hundred
 * characters, so 100,000 rows are tens of MB. They are deleted with their session; at that size no
 * retention job is needed.
 *
 * id orders the runs (ids grow in start order) and pages the runs route; runId is the uuid the
 * run's API requests carry (sessionRequests.runId, migration 33), unique, so the two read together.
 * The key carries userId and targets sessions_id_userId_key (migration 19), like the other session
 * tables, so a run can only belong to a session of its own user. The ("sessionId", "id") index
 * serves the session's runs newest first, its latest closed run and its open one, and the cascade;
 * the partial index on open rows serves the start-up close.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "runs" (
       "id" BIGSERIAL PRIMARY KEY,
       "runId" UUID NOT NULL,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "endedAt" TIMESTAMP WITH TIME ZONE,
       "outcome" TEXT CHECK ("outcome" IN
         ('finished', 'failed', 'stopped', 'interrupted', 'stalled')),
       "error" TEXT,
       "reply" TEXT CHECK (char_length("reply") <= 32000),
       "replyTruncated" BOOLEAN NOT NULL DEFAULT false,
       CONSTRAINT "runs_runId_key" UNIQUE ("runId"),
       CONSTRAINT "runs_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "runs_open_or_closed_check" CHECK (
         ("endedAt" IS NULL AND "outcome" IS NULL AND "error" IS NULL AND "reply" IS NULL
           AND NOT "replyTruncated")
         OR ("endedAt" IS NOT NULL AND "outcome" IS NOT NULL AND "reply" IS NOT NULL)),
       CONSTRAINT "runs_error_check" CHECK ("error" IS NULL OR "outcome" = 'failed')
     )`,
    { transaction },
  );
  await sequelize.query(`CREATE INDEX "runs_sessionId_id" ON "runs" ("sessionId", "id")`, {
    transaction,
  });
  await sequelize.query(`CREATE INDEX "runs_open" ON "runs" ("id") WHERE "endedAt" IS NULL`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "runs"', { transaction });
};
