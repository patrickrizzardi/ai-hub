import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The per-user audit log of server access (modules/hostAccess/audit.ts): one row per command an agent
 * runs on a server, an observe probe or an admin command, written before the command runs and closed
 * when it ends. Command text, reason and output are stored scrubbed of the secret values the hub
 * holds for the user; the raw text is never written.
 *
 *  - `level`: observe (a probe from the registry, named in `probe`) or admin (`command`, with the
 *    reason the agent gave). At least one of probe and command is set.
 *  - `serverId` and `grantId`: the server the command ran on and the grant that allowed it. Plain
 *    nullable integers for now with no key; the migrations that add the servers and grants tables
 *    add the keys.
 *  - `status`: running (the command has not ended), done, failed, interrupted (the hub stopped
 *    while it was running), detachedPending (a detached admin run whose result is not in yet).
 *    Exactly the two unfinished states have no `finishedAt`.
 *  - `output` is at most 262144 bytes (256 KiB) of UTF-8, `truncated` true when the command wrote
 *    more; a truncated row always has an output. A failed command keeps its scrubbed error text in
 *    `output`, so the log has one place for what a command said.
 *
 * Owned by its user like modelCalls (migration 21): the composite keys carry userId, so the agent and
 * the session must be that user's. Deleting an agent or a session nulls only its own column, so the
 * log outlives both; deleting the user deletes it.
 *
 * Only adds: one table. The down drops it, and every logged command with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const MAX_OUTPUT_BYTES = 256 * 1024;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "hostCommands" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "sessionId" UUID,
       "agentId" BIGINT,
       "level" TEXT NOT NULL,
       "serverId" BIGINT,
       "grantId" BIGINT,
       "probe" TEXT,
       "command" TEXT,
       "reason" TEXT,
       "detached" BOOLEAN NOT NULL DEFAULT false,
       "status" TEXT NOT NULL,
       "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "finishedAt" TIMESTAMP WITH TIME ZONE,
       "exitCode" INTEGER,
       "output" TEXT,
       "truncated" BOOLEAN NOT NULL DEFAULT false,
       CONSTRAINT "hostCommands_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "hostCommands_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("agentId") ON UPDATE CASCADE,
       CONSTRAINT "hostCommands_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE,
       CONSTRAINT "hostCommands_level_check" CHECK ("level" IN ('observe', 'admin')),
       CONSTRAINT "hostCommands_what_check" CHECK ("probe" IS NOT NULL OR "command" IS NOT NULL),
       CONSTRAINT "hostCommands_serverId_check" CHECK ("serverId" IS NULL OR "serverId" > 0),
       CONSTRAINT "hostCommands_grantId_check" CHECK ("grantId" IS NULL OR "grantId" > 0),
       CONSTRAINT "hostCommands_status_check" CHECK (
         "status" IN ('running', 'done', 'failed', 'interrupted', 'detachedPending')
       ),
       CONSTRAINT "hostCommands_finished_check" CHECK (
         ("status" IN ('running', 'detachedPending')) = ("finishedAt" IS NULL)
       ),
       CONSTRAINT "hostCommands_output_check" CHECK (
         "output" IS NULL OR octet_length("output") <= ${MAX_OUTPUT_BYTES}
       ),
       CONSTRAINT "hostCommands_truncated_check" CHECK (NOT "truncated" OR "output" IS NOT NULL)
     )`,
  );
  // the owner's log, newest first, paged by id; also the cascade from users
  await run(
    transaction,
    'CREATE INDEX "hostCommands_user_id" ON "hostCommands" ("userId", "id" DESC)',
  );
  // the startup reconcile of commands still running
  await run(
    transaction,
    `CREATE INDEX "hostCommands_running" ON "hostCommands" ("id") WHERE "status" = 'running'`,
  );
  // serve the SET NULL when an agent or a session is deleted
  await run(transaction, 'CREATE INDEX "hostCommands_agentId" ON "hostCommands" ("agentId")');
  await run(transaction, 'CREATE INDEX "hostCommands_sessionId" ON "hostCommands" ("sessionId")');
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "hostCommands"');
};
