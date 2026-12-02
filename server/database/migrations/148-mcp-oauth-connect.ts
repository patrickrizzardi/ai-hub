import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The browser sign-in ("Connect") for remote MCP servers (server/modules/mcp/oauthConnect.ts).
 *
 * mcpServers.oauthSettings: what the owner typed for the Connect, saved with the server's own save
 * (shared/validation/McpServer.ts McpOAuthSettingsSchema): scope, extra authorize parameters, the
 * authorize, token and registration addresses entered when the server publishes no OAuth metadata,
 * and the path of a nested token response. Not secret; a renewal reads the token address from it.
 * Null until saved.
 *
 * mcpServers.oauthConnectResult: how the last Connect that came back ended, {at, ok, reason}, so a
 * client that did not see it (the sign-in opens in another tab) can; null before the first.
 *
 * mcpOAuthFlows: one row per Connect that has started and not yet come back from the provider.
 * stateHash is the SHA-256 of the `state` the provider sends back (the state itself is never
 * stored); the callback finds the row by it and deletes it in the same statement, so a state works
 * once. sealed* is the flow's secrets as one value sealed with the hub's key (the PKCE verifier,
 * and the client ID and secret): the same three columns and bound-context sealing as the backup
 * settings. A row lives ten minutes (expiresAt) and goes with its user or server.
 *
 * Only adds. The down drops the flows (ten-minute rows, nothing durable) and refuses while any
 * server holds oauthSettings, with how many, since dropping the column would lose what the owner
 * entered, an entered token address included, which a Connect-made sign-in renews through.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       ADD COLUMN "oauthSettings" JSONB,
       ADD COLUMN "oauthConnectResult" JSONB,
       ADD CONSTRAINT "mcpServers_oauthSettings_check" CHECK (
         "oauthSettings" IS NULL OR jsonb_typeof("oauthSettings") = 'object'),
       ADD CONSTRAINT "mcpServers_oauthConnectResult_check" CHECK (
         "oauthConnectResult" IS NULL OR jsonb_typeof("oauthConnectResult") = 'object')`,
  );
  await run(
    transaction,
    `CREATE TABLE "mcpOAuthFlows" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "mcpServerId" BIGINT NOT NULL,
       "stateHash" TEXT NOT NULL,
       "sealedCiphertext" BYTEA NOT NULL,
       "sealedNonce" BYTEA NOT NULL,
       "sealedKeyVersion" INTEGER NOT NULL CHECK ("sealedKeyVersion" >= 1),
       "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "mcpOAuthFlows_stateHash_key" UNIQUE ("stateHash"),
       CONSTRAINT "mcpOAuthFlows_stateHash_check" CHECK ("stateHash" ~ '^[0-9a-f]{64}$'),
       CONSTRAINT "mcpOAuthFlows_server_fkey" FOREIGN KEY ("mcpServerId", "userId")
         REFERENCES "mcpServers" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "mcpOAuthFlows_user_fkey" FOREIGN KEY ("userId")
         REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "mcpOAuthFlows_userId_mcpServerId_idx" ON "mcpOAuthFlows" ("userId", "mcpServerId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(transaction, 'LOCK TABLE "mcpServers" IN SHARE MODE');
  const [row] = await sequelize.query<{ total: number }>(
    `SELECT count(*)::int AS "total" FROM "mcpServers" WHERE "oauthSettings" IS NOT NULL`,
    { type: QueryTypes.SELECT, transaction },
  );
  // a count query always returns one row; reading a missing one as 0 would let the down drop data
  if (row === undefined || typeof row.total !== 'number') {
    throw new Error(
      'Migration 148: the count query returned no usable row, so nothing was changed',
    );
  }
  if (row.total > 0) {
    throw new Error(
      `Cannot roll back migration 148: ${row.total} MCP ${row.total === 1 ? 'server holds its' : 'servers hold their'} saved OAuth settings (scope, extra parameters, entered addresses). ` +
        'Clear each one with PATCH /api/v1/mcp-servers/:id and "oauthSettings": null first, then roll back again.',
    );
  }
  await run(transaction, `DROP TABLE "mcpOAuthFlows"`);
  await run(
    transaction,
    `ALTER TABLE "mcpServers"
       DROP CONSTRAINT "mcpServers_oauthConnectResult_check",
       DROP CONSTRAINT "mcpServers_oauthSettings_check",
       DROP COLUMN "oauthConnectResult",
       DROP COLUMN "oauthSettings"`,
  );
};
