import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 148 (mcpServers.oauthSettings, the mcpOAuthFlows table), over a user with an MCP server
 * that signs in with OAuth. High tier (migration; the flow table is what makes a callback's state
 * single-use and owner-bound, and the settings decide where a renewal goes). A pure add: the server
 * from before reads as no settings.
 */

const fixture = { user: 0, other: 0, server: 0, otherServer: 0, oauthSecret: 0 };
const NONCE = Buffer.alloc(12, 1);
const hashOf = (): string => Bun.CryptoHasher.hash('sha256', crypto.randomUUID(), 'hex');

const secretOf = async (queries: Queries, userId: number): Promise<number> =>
  queries.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "createdAt", "updatedAt")
     VALUES ($1, 'mcp', $2, $3, $4, 1, false, now(), now())`,
    [userId, `sign-in ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE],
  );

const insertFlow = async (
  queries: Queries,
  fields: Record<string, unknown>,
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    mcpServerId: fixture.server,
    stateHash: hashOf(),
    sealedCiphertext: Buffer.alloc(30, 3),
    sealedNonce: NONCE,
    sealedKeyVersion: 1,
    expiresAt: new Date(Date.now() + 600_000),
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "mcpOAuthFlows" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'connect owner');
    fixture.other = await newUser(db, 'connect other');
    fixture.oauthSecret = await secretOf(db, fixture.user);
    fixture.server = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "oauthClientId", "oauthSecretId")
       VALUES ($1, 'signed_in', 'https://mcp.example.com/mcp', 'id.1', $2)`,
      [fixture.user, fixture.oauthSecret],
    );
    fixture.otherServer = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url")
       VALUES ($1, 'theirs', 'https://mcp.example.com/mcp')`,
      [fixture.other],
    );
  },

  // Bug caught: the server from before gaining settings or a result; settings or a result that are
  // not an object (the code reads them as one); a flow with a state that is not
  // a SHA-256, a state used twice, a flow for another user's server, or one that survives its server.
  afterUp: async (db) => {
    expect(
      await db.one(
        `SELECT "oauthSettings", "oauthConnectResult" FROM "mcpServers" WHERE "id" = $1`,
        [fixture.server],
      ),
    ).toEqual({ oauthSettings: null, oauthConnectResult: null });
    await db.probe(async (queries) => {
      const plain = await queries.id(
        `INSERT INTO "mcpServers" ("userId", "name", "url")
         VALUES ($1, 'plain', 'https://mcp.example.com/mcp')`,
        [fixture.user],
      );
      expect(
        await queries.refusal(`UPDATE "mcpServers" SET "oauthSettings" = '{}' WHERE "id" = $1`, [
          plain,
        ]),
      ).toBeNull();
      expect(
        await queries.refusal(
          `UPDATE "mcpServers" SET "oauthConnectResult" = '"failed"' WHERE "id" = $1`,
          [plain],
        ),
      ).toBe('mcpServers_oauthConnectResult_check');
      expect(
        await queries.refusal(`UPDATE "mcpServers" SET "oauthSettings" = '[]' WHERE "id" = $1`, [
          fixture.server,
        ]),
      ).toBe('mcpServers_oauthSettings_check');
      expect(
        await queries.refusal(
          `UPDATE "mcpServers" SET "oauthSettings" = '{"scope":"a"}' WHERE "id" = $1`,
          [fixture.server],
        ),
      ).toBeNull();
      const sharedHash = hashOf();
      expect([
        await insertFlow(queries, {}),
        await insertFlow(queries, { stateHash: 'not-a-hash' }),
        await insertFlow(queries, { stateHash: sharedHash }),
        await insertFlow(queries, { stateHash: sharedHash }),
        await insertFlow(queries, { mcpServerId: fixture.otherServer }),
      ]).toEqual([
        null,
        'mcpOAuthFlows_stateHash_check',
        null,
        'mcpOAuthFlows_stateHash_key',
        'mcpOAuthFlows_server_fkey',
      ]);
      expect(
        await queries.refusal(`DELETE FROM "mcpServers" WHERE "id" = $1`, [fixture.server]),
      ).toBeNull();
      expect(
        await queries.count(
          `SELECT count(*)::int AS "n" FROM "mcpOAuthFlows" WHERE "userId" = $1`,
          [fixture.user],
        ),
      ).toBe(0);
    });
  },

  // A down with a server that holds settings refuses with the count; with none it runs.
  beforeDown: async (db) => {
    await db.rows(`UPDATE "mcpServers" SET "oauthSettings" = '{"scope":"a"}' WHERE "id" = $1`, [
      fixture.server,
    ]);
    await expect(db.migrate('148-mcp-oauth-connect', 'down')).rejects.toThrow(
      /1 MCP server holds its saved OAuth settings/,
    );
    await db.rows(`UPDATE "mcpServers" SET "oauthSettings" = NULL WHERE "id" = $1`, [
      fixture.server,
    ]);
  },

  // Bug caught: a down that leaves the table or column behind, or takes the server with them.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE ("table_name" = 'mcpServers' AND "column_name" IN ('oauthSettings', 'oauthConnectResult'))
             OR "table_name" = 'mcpOAuthFlows'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "oauthClientId" FROM "mcpServers" WHERE "id" = $1`, [fixture.server]),
    ).toEqual({ oauthClientId: 'id.1' });
    // the older downs (129's, 146's) refuse while a server or an mcp secret remains, so this step's go
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" IN ($1, $2)`, [
      fixture.server,
      fixture.otherServer,
    ]);
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [fixture.oauthSecret]);
  },
};

export default step;
