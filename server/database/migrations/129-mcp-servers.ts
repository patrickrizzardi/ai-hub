import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Remote MCP servers (server/modules/mcp): the hosted MCP servers each user adds (Meshy first), the
 * API key that signs in to one, and which agents use which. Two new tables, and the secrets store
 * takes a sixth kind, `mcp`.
 *
 *  - mcpServers: one per user-owned server. name is the tool prefix (`mcp__<name>__<tool>`): a
 *    lowercase letter then up to 30 lowercase letters, digits or underscores, with no double
 *    underscore (the CLI splits a tool's name on it) and never `hub`, the name of the hub's own
 *    tools. url is https only and carries no user:password (the database holds both, the code the
 *    full form: shared/validation/McpServer.ts). secretId is the sealed API key, a secret of kind
 *    `mcp` of the same user (a composite key over the secret's id, user and kind, the key's kind
 *    held to 'mcp'), null for a server that needs none; the database will not let the secret go
 *    while the server stands. testedAt and testResult (the tools the last Test listed, or why it
 *    failed) are set together. A user's server names are unique. Deleting the user deletes their
 *    servers.
 *  - agentMcpServers: which agents use which server, as agentProjects links agents to projects:
 *    both sides carry userId in composite keys, so a link across users is refused by the database,
 *    and a link goes when either side is deleted.
 *
 * secrets: the kind check takes 'mcp'. The scope check needs no change: an mcp secret carries no
 * project and no variable name, as a server's key. secretEvents' kind check takes 'mcp' too. The
 * redefined checks are declared in the migration's step. The unique key over (id, userId, kind)
 * the server key already needs exists since migration 104.
 *
 * Deploy order: stop the hub, migrate, start the new hub. The redefined checks take an ACCESS
 * EXCLUSIVE lock and scan secrets and secretEvents, and the code before this migration does not
 * know the new kind; the up waits at most 10 s for a lock (lock_timeout) rather than queue behind a
 * running hub.
 *
 * The down refuses while any MCP server exists, with how many, since dropping one would lose its
 * only stored API key and its attachments (delete each one first: DELETE /api/v1/mcp-servers/:id),
 * then while a secret of kind 'mcp' remains with no server row to own it. Run with none of either,
 * it deletes the change log's lines of kind 'mcp' (the older code cannot read the kind), printing
 * how many, drops the two tables and narrows both checks again.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const countOf = async (transaction: Transaction, sql: string): Promise<number> => {
  const [row] = await sequelize.query<{ total: number }>(sql, {
    type: QueryTypes.SELECT,
    transaction,
  });
  // A count query always returns one row. Reading a missing row as 0 would let down()
  // pass its "no servers exist" guard and drop the tables with their data.
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(
      `Migration 129: the count query returned no usable row, so nothing was changed: ${sql}`,
    );
  }
  return row.total;
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server', 'mcp'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server', 'mcp'))`,
  );
  await run(
    transaction,
    `CREATE TABLE "mcpServers" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "name" TEXT NOT NULL,
       "url" TEXT NOT NULL,
       "secretId" BIGINT,
       "secretKind" TEXT NOT NULL DEFAULT 'mcp',
       "testedAt" TIMESTAMP WITH TIME ZONE,
       "testResult" JSONB,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "mcpServers_name_check" CHECK (
         "name" ~ '^[a-z][a-z0-9_]{0,30}$' AND "name" !~ '__' AND "name" <> 'hub'),
       CONSTRAINT "mcpServers_url_check" CHECK (
         length("url") <= 2048 AND "url" ~ '^https://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$'),
       CONSTRAINT "mcpServers_secretKind_check" CHECK ("secretKind" = 'mcp'),
       CONSTRAINT "mcpServers_test_check" CHECK (("testedAt" IS NULL) = ("testResult" IS NULL)),
       CONSTRAINT "mcpServers_userId_name_key" UNIQUE ("userId", "name"),
       CONSTRAINT "mcpServers_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "mcpServers_secretId_key" UNIQUE ("secretId"),
       CONSTRAINT "mcpServers_user_fkey" FOREIGN KEY ("userId")
         REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "mcpServers_secret_fkey" FOREIGN KEY ("secretId", "userId", "secretKind")
         REFERENCES "secrets" ("id", "userId", "kind")
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "agentMcpServers" (
       "agentId" BIGINT NOT NULL,
       "mcpServerId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       PRIMARY KEY ("agentId", "mcpServerId"),
       CONSTRAINT "agentMcpServers_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "agentMcpServers_mcpServer_fkey" FOREIGN KEY ("mcpServerId", "userId")
         REFERENCES "mcpServers" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serves the reverse lookup ("agents using this server") and the cascade delete from mcpServers
  await run(
    transaction,
    `CREATE INDEX "agentMcpServers_mcpServerId_idx" ON "agentMcpServers" ("mcpServerId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "mcpServers" IN SHARE MODE');
  const servers = await countOf(transaction, `SELECT count(*)::int AS "total" FROM "mcpServers"`);
  if (servers > 0) {
    throw new Error(
      `Cannot roll back migration 129: ${servers} MCP ${servers === 1 ? 'server holds its' : 'servers hold their'} stored API key and agent attachments. ` +
        'Delete each one with DELETE /api/v1/mcp-servers/:id first, then roll back again.',
    );
  }
  await run(transaction, 'LOCK TABLE "secrets" IN SHARE MODE');
  const stray = await countOf(
    transaction,
    `SELECT count(*)::int AS "total" FROM "secrets" WHERE "kind" = 'mcp'`,
  );
  if (stray > 0) {
    throw new Error(
      `Cannot roll back migration 129: ${stray} MCP ${stray === 1 ? 'secret remains' : 'secrets remain'} with no server row to own ${stray === 1 ? 'it' : 'them'}. ` +
        `Delete them (DELETE FROM "secrets" WHERE "kind" = 'mcp'), then roll back again.`,
    );
  }
  await run(transaction, `DROP TABLE "agentMcpServers"`);
  await run(transaction, `DROP TABLE "mcpServers"`);
  const lines = await countOf(
    transaction,
    `WITH gone AS (DELETE FROM "secretEvents" WHERE "kind" = 'mcp' RETURNING 1)
     SELECT count(*)::int AS "total" FROM gone`,
  );
  await run(
    transaction,
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_kind_check",
       ADD CONSTRAINT "secretEvents_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_kind_check",
       ADD CONSTRAINT "secrets_kind_check"
         CHECK ("kind" IN ('model', 'git', 'project', 'service', 'server'))`,
  );
  if (lines > 0) {
    console.warn(
      `Migration 129 down: if this rollback commits, ${lines} change log ${lines === 1 ? 'line' : 'lines'} of kind 'mcp' ${lines === 1 ? 'is' : 'are'} gone.`,
    );
  }
};
