import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, other: 0, hosted: 0, bastion: 0, otherBastion: 0 };

const insertMcp = async (
  queries: Queries,
  fields: Record<string, unknown>,
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    name: `m${crypto.randomUUID().slice(0, 8)}`,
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

const database = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  url: 'postgres://db.internal:5432',
  databaseKind: 'postgres',
  databaseHost: 'db.internal',
  databasePort: 5432,
  databaseUsername: 'reader',
  databaseTls: true,
  ...fields,
});

const step: Step = {
  declares: {
    constraints: {
      'mcpServers.mcpServers_url_check':
        'widened: a database row has the derived <kind>://<host>:<port> address',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'database owner');
    fixture.other = await newUser(db, 'database other');
    fixture.bastion = await db.id(
      `INSERT INTO "servers" ("userId", "name", "host", "sshUser") VALUES ($1, 'jump', 'jump.example.com', 'me')`,
      [fixture.user],
    );
    fixture.otherBastion = await db.id(
      `INSERT INTO "servers" ("userId", "name", "host", "sshUser") VALUES ($1, 'theirs', 'x.example.com', 'me')`,
      [fixture.other],
    );
    fixture.hosted = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url") VALUES ($1, 'hosted_db', 'https://mcp.example.com/mcp')`,
      [fixture.user],
    );
  },

  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "databaseKind", "bastionServerId" FROM "mcpServers" WHERE "id" = $1`, [
        fixture.hosted,
      ]),
    ).toEqual({ databaseKind: null, bastionServerId: null });
    await db.probe(async (queries) => {
      const secret = await queries.id(
        `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
           "multiline", "createdAt", "updatedAt")
         VALUES ($1, 'mcp', 'k', $2, $3, 1, false, now(), now())`,
        [fixture.user, Buffer.alloc(20, 2), Buffer.alloc(12, 1)],
      );
      expect([
        await insertMcp(queries, database()),
        await insertMcp(
          queries,
          database({ bastionServerId: fixture.bastion, databaseName: 'app' }),
        ),
        await insertMcp(queries, database({ url: 'http://db.internal:5432' })),
        await insertMcp(queries, database({ url: 'postgres://db.internal:5433' })),
        await insertMcp(queries, { url: 'postgres://db.internal:5432' }),
        await insertMcp(queries, database({ databaseHost: 'db:1', url: 'postgres://db:1:5432' })),
        await insertMcp(queries, database({ databaseHost: 'a/b', url: 'postgres://a/b:5432' })),
        await insertMcp(queries, database({ databaseUsername: null })),
        await insertMcp(queries, database({ databasePort: 0, url: 'postgres://db.internal:0' })),
        await insertMcp(
          queries,
          database({ databasePort: 65_536, url: 'postgres://db.internal:65536' }),
        ),
        await insertMcp(
          queries,
          database({ databaseKind: 'oracle', url: 'oracle://db.internal:5432' }),
        ),
        await insertMcp(queries, { databaseName: 'app' }),
        await insertMcp(queries, database({ oauthClientId: 'x', oauthSecretId: secret })),
        await insertMcp(queries, database({ bastionServerId: fixture.otherBastion })),
      ]).toEqual([
        null,
        null,
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_bastionServer_fkey',
      ]);
      expect(
        await insertMcp(
          queries,
          database({
            databaseKind: 'mysql',
            databasePort: 3306,
            url: 'mysql://db.internal:3306',
            sshServerId: fixture.bastion,
            sshPort: 1,
            sshPath: '/x',
          }),
        ),
      ).not.toBeNull();
      expect(
        await insertMcp(queries, database({ bastionServerId: fixture.bastion, name: 'k' })),
      ).toBeNull();
      expect(
        await queries.refusal(`DELETE FROM "servers" WHERE "id" = $1`, [fixture.bastion]),
      ).toBe('mcpServers_bastionServer_fkey');
    });
  },

  beforeDown: async (db) => {
    const entry = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "databaseKind", "databaseHost",
         "databasePort", "databaseUsername", "databaseTls")
       VALUES ($1, 'a_database', 'redis://cache.internal:6379', 'redis', 'cache.internal', 6379,
         'reader', false)`,
      [fixture.user],
    );
    await expect(db.migrate('2026_12_26_213007_mcp_databases', 'down')).rejects.toThrow(
      /1 database entry exists/,
    );
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [entry]);
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'mcpServers' AND "column_name" LIKE 'database%'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "url" FROM "mcpServers" WHERE "id" = $1`, [fixture.hosted]),
    ).toEqual({ url: 'https://mcp.example.com/mcp' });
    expect(await insertMcp(db, { url: 'postgres://db.internal:5432' })).toBe(
      'mcpServers_url_check',
    );
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [fixture.hosted]);
    await db.rows(`DELETE FROM "servers" WHERE "id" IN ($1, $2)`, [
      fixture.bastion,
      fixture.otherBastion,
    ]);
  },
};

export default step;
