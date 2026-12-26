import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const HTTPS_URL = `"url" ~ '^https://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$'`;
const SSH_LOOPBACK_URL = `"url" = 'http://127.0.0.1:' || "sshPort"::text || "sshPath"`;
const DATABASE_URL = `"url" = "databaseKind" || '://' || "databaseHost" || ':' || "databasePort"::text`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       ADD COLUMN "databaseKind" TEXT,
       ADD COLUMN "databaseHost" TEXT,
       ADD COLUMN "databasePort" INTEGER,
       ADD COLUMN "databaseName" TEXT,
       ADD COLUMN "databaseUsername" TEXT,
       ADD COLUMN "databaseTls" BOOLEAN,
       ADD COLUMN "databaseCaPem" TEXT,
       ADD COLUMN "bastionServerId" BIGINT,
       DROP CONSTRAINT "mcpServers_url_check",
       ADD CONSTRAINT "mcpServers_url_check" CHECK (
         length("url") <= 2048 AND (
           ("sshServerId" IS NULL AND "databaseKind" IS NULL AND ${HTTPS_URL})
           OR ("sshServerId" IS NOT NULL AND ${SSH_LOOPBACK_URL})
           OR ("databaseKind" IS NOT NULL AND ${DATABASE_URL}))),
       ADD CONSTRAINT "mcpServers_database_check" CHECK (
         ("databaseKind" IS NULL) = ("databaseHost" IS NULL)
         AND ("databaseKind" IS NULL) = ("databasePort" IS NULL)
         AND ("databaseKind" IS NULL) = ("databaseUsername" IS NULL)
         AND ("databaseKind" IS NULL) = ("databaseTls" IS NULL)
         AND ("databaseKind" IS NOT NULL OR (
           "databaseName" IS NULL AND "databaseCaPem" IS NULL AND "bastionServerId" IS NULL))
         AND ("databaseKind" IS NULL OR (
           "databaseKind" IN ('postgres', 'mysql', 'redis')
           AND "databaseHost" ~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'
           AND "databasePort" BETWEEN 1 AND 65535
           AND "databaseUsername" ~ '^[^[:cntrl:]]{1,128}$'
           AND ("databaseName" IS NULL OR "databaseName" ~ '^[^[:cntrl:]]{1,128}$')
           AND ("databaseCaPem" IS NULL OR length("databaseCaPem") <= 20000)
           AND "sshServerId" IS NULL
           AND "oauthSecretId" IS NULL))),
       ADD CONSTRAINT "mcpServers_bastionServer_fkey" FOREIGN KEY ("bastionServerId", "userId")
         REFERENCES "servers" ("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "mcpServers_bastionServerId_idx" ON "mcpServers" ("bastionServerId")
       WHERE "bastionServerId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "mcpServers" IN SHARE MODE');
  const [row] = await sequelize.query<{ total: number }>(
    `SELECT count(*)::int AS "total" FROM "mcpServers" WHERE "databaseKind" IS NOT NULL`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error('The databases count query returned no usable row, so nothing was changed');
  }
  if (row.total > 0) {
    throw new Error(
      `Cannot roll back the MCP databases migration: ${row.total} database ${row.total === 1 ? 'entry exists' : 'entries exist'}. ` +
        'Delete each one first (DELETE /api/v1/mcp-servers/:id), then roll back again.',
    );
  }
  await run(transaction, `DROP INDEX "mcpServers_bastionServerId_idx"`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       DROP CONSTRAINT "mcpServers_bastionServer_fkey",
       DROP CONSTRAINT "mcpServers_database_check",
       DROP CONSTRAINT "mcpServers_url_check",
       ADD CONSTRAINT "mcpServers_url_check" CHECK (
         length("url") <= 2048 AND (
           ("sshServerId" IS NULL AND ${HTTPS_URL})
           OR ("sshServerId" IS NOT NULL AND ${SSH_LOOPBACK_URL}))),
       DROP COLUMN "bastionServerId",
       DROP COLUMN "databaseCaPem",
       DROP COLUMN "databaseTls",
       DROP COLUMN "databaseUsername",
       DROP COLUMN "databaseName",
       DROP COLUMN "databasePort",
       DROP COLUMN "databaseHost",
       DROP COLUMN "databaseKind"`,
  );
};
