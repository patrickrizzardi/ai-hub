import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * OAuth sign-in for remote MCP servers (server/modules/mcp/bearerToken.ts): a server that signs in
 * with a client ID, client secret and refresh token the owner pastes once, whose short-lived access
 * token the hub renews by itself.
 *
 * mcpServers.oauthClientId: the client ID, not secret, shown in the server's view.
 * mcpServers.oauthSecretId: the sealed secret (kind `mcp`, the same composite key as secretId)
 * holding the client secret, the refresh token and the cached access token with its expiry, as one
 * value, so a refresh writes the rotated refresh token and the new access token in one update.
 * oauthSecretKind pins that key's kind to 'mcp'.
 *
 * Checks: the client ID and the secret are set together, and a server signs in with an API key or
 * with OAuth, never both. Only adds: every server from before reads as no OAuth.
 *
 * The down refuses while any server holds an OAuth sign-in, with how many, since dropping the
 * columns would lose the only stored copy of its client secret and refresh token (clear each one
 * first: PATCH /api/v1/mcp-servers/:id with oauth null).
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       ADD COLUMN "oauthClientId" TEXT,
       ADD COLUMN "oauthSecretId" BIGINT,
       ADD COLUMN "oauthSecretKind" TEXT NOT NULL DEFAULT 'mcp',
       ADD CONSTRAINT "mcpServers_oauthSecretKind_check" CHECK ("oauthSecretKind" = 'mcp'),
       ADD CONSTRAINT "mcpServers_oauth_check" CHECK (
         ("oauthClientId" IS NULL) = ("oauthSecretId" IS NULL)
         AND ("oauthClientId" IS NULL OR btrim("oauthClientId") <> '')),
       ADD CONSTRAINT "mcpServers_one_auth_check" CHECK (
         "secretId" IS NULL OR "oauthSecretId" IS NULL),
       ADD CONSTRAINT "mcpServers_oauthSecretId_key" UNIQUE ("oauthSecretId"),
       ADD CONSTRAINT "mcpServers_oauthSecret_fkey"
         FOREIGN KEY ("oauthSecretId", "userId", "oauthSecretKind")
         REFERENCES "secrets" ("id", "userId", "kind")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "mcpServers" IN SHARE MODE');
  const [row] = await sequelize.query<{ total: number }>(
    `SELECT count(*)::int AS "total" FROM "mcpServers" WHERE "oauthSecretId" IS NOT NULL`,
    { type: QueryTypes.SELECT, transaction },
  );
  // a count query always returns one row; reading a missing one as 0 would let the down drop data
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(
      'Migration 146: the count query returned no usable row, so nothing was changed',
    );
  }
  if (row.total > 0) {
    throw new Error(
      `Cannot roll back migration 146: ${row.total} MCP ${row.total === 1 ? 'server holds its' : 'servers hold their'} stored OAuth client secret and refresh token. ` +
        'Clear each one with PATCH /api/v1/mcp-servers/:id and "oauth": null first, then roll back again.',
    );
  }
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       DROP CONSTRAINT "mcpServers_oauthSecret_fkey",
       DROP CONSTRAINT "mcpServers_oauthSecretId_key",
       DROP CONSTRAINT "mcpServers_one_auth_check",
       DROP CONSTRAINT "mcpServers_oauth_check",
       DROP CONSTRAINT "mcpServers_oauthSecretKind_check",
       DROP COLUMN "oauthSecretKind",
       DROP COLUMN "oauthSecretId",
       DROP COLUMN "oauthClientId"`,
  );
};
