import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Per-agent SSH access (modules/hostAccess/sshAccess.ts) and the two keys the command log
 * (migration 103) was waiting for.
 *
 *  - sshAccess: the user's grant of the `ssh` tool to one agent, of two kinds: the `base` (the
 *    Tools tab's tick and timer) and the `layer` (an approved access request, which sits over the
 *    base for its own time). expiresAt null is no time limit; revokedAt is set when the grant is
 *    revoked or replaced by a new one of its kind. A row is live while revokedAt is null and
 *    expiresAt is null or ahead; nothing relies on a timer, every reader compares the time, and an
 *    ended row (revoked or past its time) never lives again. At most one unrevoked row per agent
 *    and kind (partial unique indexes), so a replace is "end the old row, add the new one".
 *    Effective access is the live layer, else the live base, else none (sshAccess.ts). The agent
 *    must be the user's own (a composite key over agents' id and userId, as hostCommands has), and
 *    deleting the agent or the user deletes its rows.
 *  - hostCommands.serverId -> servers(id) and hostCommands.grantId -> sshAccess(id), both ON DELETE
 *    SET NULL, so the log outlives the server and the grant, and an index on each for that delete.
 *    migration 103 left both columns as plain numbers; a number that names no row (nothing
 *    writes them before this migration, but a command logged by hand could hold any) is set to
 *    null first, since the key refuses it. The step declares both columns for that rewrite.
 *
 *  - servers.hostKeyChangedAt: when a connection found a different host key from the pinned one.
 *    The old pin is kept (so the person can compare) but is no longer confirmed: hostKeyConfirmedAt
 *    is cleared and no connection uses the pin until a confirm sets hostKeyConfirmedAt again and
 *    clears hostKeyChangedAt. servers_hostKey_check is redefined for it: a pin is held with exactly
 *    one of the two times, never both, and neither time exists without a pin. The step declares it.
 *
 * The down drops the keys and the table, and the new column (an unconfirmed pin is dropped with it,
 * since the old constraint allows a pin only while confirmed: the server is to be confirmed again); every grant is gone with it (an agent has no ssh access
 * until the user grants it again), and the log keeps its rows, grantId and serverId as plain numbers.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sshAccess" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "agentId" BIGINT NOT NULL,
       "kind" TEXT NOT NULL,
       "expiresAt" TIMESTAMP WITH TIME ZONE,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "revokedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "sshAccess_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sshAccess_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sshAccess_kind_check" CHECK ("kind" IN ('base', 'layer')),
       CONSTRAINT "sshAccess_expiresAt_check" CHECK ("expiresAt" IS NULL OR "expiresAt" > "createdAt")
     )`,
  );
  // at most one row per agent and kind that has not been revoked or replaced
  await run(
    transaction,
    `CREATE UNIQUE INDEX "sshAccess_agent_kind_unrevoked" ON "sshAccess" ("agentId", "kind") WHERE "revokedAt" IS NULL`,
  );
  // the cascade from users
  await run(transaction, 'CREATE INDEX "sshAccess_userId" ON "sshAccess" ("userId")');

  await run(
    transaction,
    `UPDATE "hostCommands" SET "serverId" = NULL
      WHERE "serverId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "servers" WHERE "servers"."id" = "hostCommands"."serverId")`,
  );
  await run(transaction, `UPDATE "hostCommands" SET "grantId" = NULL WHERE "grantId" IS NOT NULL`);
  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       ADD CONSTRAINT "hostCommands_server_fkey" FOREIGN KEY ("serverId")
         REFERENCES "servers" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
       ADD CONSTRAINT "hostCommands_grant_fkey" FOREIGN KEY ("grantId")
         REFERENCES "sshAccess" ("id") ON DELETE SET NULL ON UPDATE CASCADE`,
  );
  // serve the SET NULL when a server or a grant is deleted
  await run(transaction, 'CREATE INDEX "hostCommands_serverId" ON "hostCommands" ("serverId")');
  await run(transaction, 'CREATE INDEX "hostCommands_grantId" ON "hostCommands" ("grantId")');

  await run(
    transaction,
    'ALTER TABLE "servers" ADD COLUMN "hostKeyChangedAt" TIMESTAMP WITH TIME ZONE',
  );
  await run(
    transaction,
    `ALTER TABLE "servers"
       DROP CONSTRAINT "servers_hostKey_check",
       ADD CONSTRAINT "servers_hostKey_check" CHECK (
         ("hostKey" IS NULL) = ("hostKeyConfirmedAt" IS NULL AND "hostKeyChangedAt" IS NULL)
         AND ("hostKeyConfirmedAt" IS NULL OR "hostKeyChangedAt" IS NULL)
         AND ("hostKey" IS NULL OR btrim("hostKey") <> ''))`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  // the old constraint allows a pin only while confirmed
  await run(
    transaction,
    `UPDATE "servers" SET "hostKey" = NULL, "hostKeyChangedAt" = NULL WHERE "hostKeyConfirmedAt" IS NULL`,
  );
  await run(
    transaction,
    `ALTER TABLE "servers"
       DROP CONSTRAINT "servers_hostKey_check",
       ADD CONSTRAINT "servers_hostKey_check" CHECK (
         ("hostKey" IS NULL) = ("hostKeyConfirmedAt" IS NULL)
         AND ("hostKey" IS NULL OR btrim("hostKey") <> ''))`,
  );
  await run(transaction, 'ALTER TABLE "servers" DROP COLUMN "hostKeyChangedAt"');
  await run(transaction, 'DROP INDEX "hostCommands_grantId"');
  await run(transaction, 'DROP INDEX "hostCommands_serverId"');
  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       DROP CONSTRAINT "hostCommands_grant_fkey",
       DROP CONSTRAINT "hostCommands_server_fkey"`,
  );
  await run(transaction, 'DROP TABLE "sshAccess"');
};
