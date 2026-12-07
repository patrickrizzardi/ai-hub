import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * MCP servers that run on one of the owner's SSH servers (shared/validation/McpServer.ts `ssh`,
 * server/modules/mcp/tunnel.ts): the hub reaches the service on that server's loopback through a
 * port forward on the server's own SSH connection, so no key, no container and no address on the
 * network is needed.
 *
 *  - mcpServers.sshServerId, sshPort, sshPath: which server, which port on its loopback and which
 *    path. All three or none (a row that is not an SSH server has none). sshServerId is a composite
 *    foreign key with userId on servers, so a server of another user cannot be named, and ON DELETE
 *    RESTRICT: a server that an MCP server still runs on cannot be deleted from under it.
 *  - url keeps meaning "the address the hub sends requests to". For an SSH server it is derived,
 *    http://127.0.0.1:<port><path>, and the check below insists on exactly that, so the one place
 *    plain http is allowed is the loopback of the server the hub tunnels to. Every other row keeps
 *    the https-only check it had.
 *  - an SSH server holds no API key and no OAuth sign-in: the service on the loopback has none.
 *
 * The up changes no row that exists: every server there is has no SSH columns and passes the same
 * https check as before. The down puts the original check back and refuses while any MCP server
 * runs on an SSH server, with how many, since dropping the columns would turn them into rows that
 * fail it.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const HTTPS_URL = `"url" ~ '^https://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$'`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       ADD COLUMN "sshServerId" BIGINT,
       ADD COLUMN "sshPort" INTEGER,
       ADD COLUMN "sshPath" TEXT,
       DROP CONSTRAINT "mcpServers_url_check",
       ADD CONSTRAINT "mcpServers_url_check" CHECK (
         length("url") <= 2048 AND (
           ("sshServerId" IS NULL AND ${HTTPS_URL})
           OR ("sshServerId" IS NOT NULL
               AND "url" = 'http://127.0.0.1:' || "sshPort"::text || "sshPath"))),
       ADD CONSTRAINT "mcpServers_ssh_check" CHECK (
         ("sshServerId" IS NULL) = ("sshPort" IS NULL)
         AND ("sshServerId" IS NULL) = ("sshPath" IS NULL)
         AND ("sshPort" IS NULL OR "sshPort" BETWEEN 1 AND 65535)
         AND ("sshPath" IS NULL OR "sshPath" ~ '^/[^[:space:][:cntrl:]?#]{0,255}$')),
       ADD CONSTRAINT "mcpServers_sshNoSignIn_check" CHECK (
         "sshServerId" IS NULL OR ("secretId" IS NULL AND "oauthSecretId" IS NULL)),
       ADD CONSTRAINT "mcpServers_sshServer_fkey" FOREIGN KEY ("sshServerId", "userId")
         REFERENCES "servers" ("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "mcpServers_sshServerId_idx" ON "mcpServers" ("sshServerId")
       WHERE "sshServerId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "mcpServers" IN SHARE MODE');
  const [row] = await sequelize.query<{ total: number }>(
    `SELECT count(*)::int AS "total" FROM "mcpServers" WHERE "sshServerId" IS NOT NULL`,
    { type: QueryTypes.SELECT, transaction },
  );
  // a count query always returns one row; reading a missing one as 0 would let the down drop data
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(
      'Migration 150: the count query returned no usable row, so nothing was changed',
    );
  }
  if (row.total > 0) {
    throw new Error(
      `Cannot roll back migration 150: ${row.total} MCP ${row.total === 1 ? 'server runs' : 'servers run'} on an SSH server. ` +
        'Delete each one first (DELETE /api/v1/mcp-servers/:id), then roll back again.',
    );
  }
  await run(transaction, `DROP INDEX "mcpServers_sshServerId_idx"`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       DROP CONSTRAINT "mcpServers_sshServer_fkey",
       DROP CONSTRAINT "mcpServers_sshNoSignIn_check",
       DROP CONSTRAINT "mcpServers_ssh_check",
       DROP CONSTRAINT "mcpServers_url_check",
       ADD CONSTRAINT "mcpServers_url_check" CHECK (
         length("url") <= 2048 AND ${HTTPS_URL}),
       DROP COLUMN "sshPath",
       DROP COLUMN "sshPort",
       DROP COLUMN "sshServerId"`,
  );
};
