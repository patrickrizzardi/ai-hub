import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const databaseCheck = (usernameRule: string): string => `
  ("databaseKind" IS NULL) = ("databaseHost" IS NULL)
  AND ("databaseKind" IS NULL) = ("databasePort" IS NULL)
  AND ("databaseKind" IS NULL) = ("databaseTls" IS NULL)
  AND ("databaseKind" IS NOT NULL OR (
    "databaseUsername" IS NULL AND "databaseName" IS NULL AND "databaseCaPem" IS NULL
    AND "bastionServerId" IS NULL))
  AND ("databaseKind" IS NULL OR (
    "databaseKind" IN ('postgres', 'mysql', 'redis')
    AND "databaseHost" ~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'
    AND "databasePort" BETWEEN 1 AND 65535
    AND ${usernameRule}
    AND ("databaseName" IS NULL OR "databaseName" ~ '^[^[:cntrl:]]{1,128}$')
    AND ("databaseCaPem" IS NULL OR length("databaseCaPem") <= 20000)
    AND "sshServerId" IS NULL
    AND "oauthSecretId" IS NULL))`;

const USERNAME_PATTERN = `"databaseUsername" ~ '^[^[:cntrl:]]{1,128}$'`;
const USERNAME_OPTIONAL_FOR_REDIS = `(
      ("databaseUsername" IS NULL AND "databaseKind" = 'redis')
      OR ("databaseUsername" IS NOT NULL AND ${USERNAME_PATTERN}))`;

const replaceDatabaseCheck = async (
  transaction: Transaction,
  usernameRule: string,
): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       DROP CONSTRAINT "mcpServers_database_check",
       ADD CONSTRAINT "mcpServers_database_check" CHECK (${databaseCheck(usernameRule)})`,
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await replaceDatabaseCheck(transaction, USERNAME_OPTIONAL_FOR_REDIS);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "mcpServers" IN SHARE MODE');
  const [row] = await sequelize.query<{ total: number }>(
    `SELECT count(*)::int AS "total" FROM "mcpServers"
      WHERE "databaseKind" IS NOT NULL AND "databaseUsername" IS NULL`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(
      'The usernameless databases count query returned no usable row, so nothing was changed',
    );
  }
  if (row.total > 0) {
    throw new Error(
      `Cannot roll back: ${row.total} Redis ${row.total === 1 ? 'entry has' : 'entries have'} no username, which the older schema cannot hold. ` +
        'Give each one a username (PATCH /api/v1/mcp-servers/:id, "default" is the server\'s own default login) or delete it, then roll back again.',
    );
  }
  await replaceDatabaseCheck(transaction, `"databaseUsername" IS NOT NULL AND ${USERNAME_PATTERN}`);
};
