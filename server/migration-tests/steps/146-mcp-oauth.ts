import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 146 (mcpServers.oauthClientId, oauthSecretId, oauthSecretKind), over a user with an MCP
 * server that signs in with an API key, and a second user. High tier (migration; these columns
 * decide which sealed secret signs the hub in to a server, and a server must never hold a key and an
 * OAuth sign-in at once). A pure add: the server from before keeps its key and reads as no OAuth.
 */

const fixture = { user: 0, other: 0, server: 0, keySecret: 0 };
const NONCE = Buffer.alloc(12, 1);

const secretOf = async (queries: Queries, userId: number, kind = 'mcp'): Promise<number> =>
  queries.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 1, false, now(), now())`,
    [userId, kind, `sign-in ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE],
  );

const insertServer = async (
  queries: Queries,
  fields: Record<string, unknown>,
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    name: `srv_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`,
    url: 'https://mcp.example.com/mcp',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "mcpServers" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'oauth owner');
    fixture.other = await newUser(db, 'oauth other');
    fixture.keySecret = await secretOf(db, fixture.user);
    fixture.server = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "secretId")
       VALUES ($1, 'keyed', 'https://mcp.example.com/mcp', $2)`,
      [fixture.user, fixture.keySecret],
    );
  },

  // Bug caught: the server from before losing its key or reading as signed in with OAuth; a client
  // ID with no secret or a secret with no client ID; an empty client ID; a server with a key and an
  // OAuth sign-in; an OAuth secret that is another user's, not of kind mcp, or shared by two servers;
  // the secret deletable while its server stands.
  afterUp: async (db) => {
    expect(
      await db.one(
        `SELECT "secretId", "oauthClientId", "oauthSecretId" FROM "mcpServers" WHERE "id" = $1`,
        [fixture.server],
      ),
    ).toEqual({ secretId: fixture.keySecret, oauthClientId: null, oauthSecretId: null });
    await db.probe(async (queries) => {
      const mine = await secretOf(queries, fixture.user);
      const theirs = await secretOf(queries, fixture.other);
      const typed = await secretOf(queries, fixture.user, 'model');
      const another = await secretOf(queries, fixture.user);
      expect([
        await insertServer(queries, { oauthClientId: 'id.1' }),
        await insertServer(queries, { oauthSecretId: mine }),
        await insertServer(queries, { oauthClientId: ' ', oauthSecretId: mine }),
        await insertServer(queries, { oauthClientId: 'id.1', oauthSecretId: theirs }),
        await insertServer(queries, { oauthClientId: 'id.1', oauthSecretId: typed }),
        await insertServer(queries, {
          oauthClientId: 'id.1',
          oauthSecretId: another,
          secretId: await secretOf(queries, fixture.user),
        }),
        await insertServer(queries, { oauthClientId: 'id.1', oauthSecretId: mine }),
        await insertServer(queries, { oauthClientId: 'id.2', oauthSecretId: mine }),
      ]).toEqual([
        'mcpServers_oauth_check',
        'mcpServers_oauth_check',
        'mcpServers_oauth_check',
        'mcpServers_oauthSecret_fkey',
        'mcpServers_oauthSecret_fkey',
        'mcpServers_one_auth_check',
        null,
        'mcpServers_oauthSecretId_key',
      ]);
      expect(await queries.refusal(`DELETE FROM "secrets" WHERE "id" = $1`, [mine])).toBe(
        'mcpServers_oauthSecret_fkey',
      );
    });
  },

  // A down with a server that holds an OAuth sign-in refuses with the count; with none it runs.
  beforeDown: async (db) => {
    const secret = await secretOf(db, fixture.user);
    const server = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "oauthClientId", "oauthSecretId")
       VALUES ($1, 'signed_in', 'https://mcp.example.com/mcp', 'id.1', $2)`,
      [fixture.user, secret],
    );
    await expect(db.migrate('146-mcp-oauth', 'down')).rejects.toThrow(
      /1 MCP server holds its stored OAuth client secret/,
    );
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [server]);
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [secret]);
  },

  // Bug caught: a down that leaves the columns behind or takes the server and its key with them.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'mcpServers' AND "column_name" LIKE 'oauth%'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "secretId" FROM "mcpServers" WHERE "id" = $1`, [fixture.server]),
    ).toEqual({ secretId: fixture.keySecret });
    // the older downs (129's) refuse while a server or an mcp secret remains, so this step's go
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [fixture.server]);
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [fixture.keySecret]);
  },
};

export default step;
