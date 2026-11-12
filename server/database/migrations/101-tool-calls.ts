import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The tool calls of each session's main conversation as rows of their own, for the Usage page's
 * Tools tab and the Efficiency tab's time in tools (modules/usageStats/toolCapture.ts writes them,
 * modules/usageStats/tools.ts reads them). The transcript (sessionMessages) still holds every call;
 * these rows are what the session view rebuilds from it, kept so a range of runs can be summed
 * without parsing transcripts.
 *
 * toolCalls: one call and its result. `toolUseId` is the SDK's tool_use id, unique within the
 * session. `runId` is the run (runs.runId) whose start and end hold the call's start, null when no
 * run does (a call from before the runs table, or one at a run's edge). `label` is the hub's one-line
 * label for the call (claude/toolEvents.ts toolLabel: Bash its command's first line, secrets
 * redacted), at most 120 characters. `startedAt` is when the CLI wrote the call, `durationMs` the
 * time from it to when the CLI wrote the result. `isError` is the result's error flag. `bashGroup`
 * and `testKey` are set on Bash calls only (usageStats/toolClass.ts): the program and its
 * subcommand, and for a call that runs tests, its command without the files it names. Deleting a
 * session deletes its calls; deleting a run leaves its calls with no run.
 *
 * Only adds: one table and its indexes, with no backfill (scripts/capture-tool-calls.ts fills the
 * history by hand). The down drops it, and every row with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "toolCalls" (
       "id" BIGSERIAL PRIMARY KEY,
       "sessionId" UUID NOT NULL
         REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "runId" UUID REFERENCES "runs" ("runId") ON DELETE SET NULL ON UPDATE CASCADE,
       "toolUseId" TEXT NOT NULL,
       "name" TEXT NOT NULL,
       "label" TEXT NOT NULL,
       "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "durationMs" INTEGER NOT NULL,
       "isError" BOOLEAN NOT NULL,
       "bashGroup" TEXT,
       "testKey" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "toolCalls_session_toolUse_key" UNIQUE ("sessionId", "toolUseId"),
       CONSTRAINT "toolCalls_durationMs_check" CHECK ("durationMs" >= 0),
       CONSTRAINT "toolCalls_label_check" CHECK (char_length("label") <= 120),
       CONSTRAINT "toolCalls_bash_check"
         CHECK ("name" = 'Bash' OR ("bashGroup" IS NULL AND "testKey" IS NULL))
     )`,
  );
  // a range's calls, read through the runs that started in it; and a run's delete. A session's
  // calls (the capture's "already stored", the backfill's "has none yet", a session's delete) are
  // read through the unique key, which starts with sessionId.
  await run(transaction, `CREATE INDEX "toolCalls_runId" ON "toolCalls" ("runId")`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "toolCalls"');
};
