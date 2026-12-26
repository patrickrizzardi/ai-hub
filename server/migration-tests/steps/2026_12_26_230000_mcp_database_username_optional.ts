import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, existing: 0 };

const insertDatabase = async (
  queries: Queries,
  fields: Record<string, unknown>,
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    name: `d${crypto.randomUUID().slice(0, 8)}`,
    url: 'redis://cache.internal:6379',
    databaseKind: 'redis',
    databaseHost: 'cache.internal',
    databasePort: 6379,
    databaseUsername: null,
    databaseTls: false,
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
  declares: {
    constraints: {
      'mcpServers.mcpServers_database_check':
        'redefined: a Redis entry may have no username (legacy AUTH with only a password)',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'redis owner');
    fixture.existing = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "databaseKind", "databaseHost",
         "databasePort", "databaseUsername", "databaseTls")
       VALUES ($1, 'kept_cache', 'redis://cache.internal:6379', 'redis', 'cache.internal', 6379,
         'default', false)`,
      [fixture.user],
    );
  },

  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "databaseUsername" FROM "mcpServers" WHERE "id" = $1`, [
        fixture.existing,
      ]),
    ).toEqual({ databaseUsername: 'default' });
    await db.probe(async (queries) => {
      expect([
        await insertDatabase(queries, {}),
        await insertDatabase(queries, { databaseUsername: 'reader' }),
        await insertDatabase(queries, {
          databaseKind: 'postgres',
          url: 'postgres://cache.internal:6379',
        }),
        await insertDatabase(queries, {
          databaseKind: 'mysql',
          url: 'mysql://cache.internal:6379',
        }),
        await insertDatabase(queries, { databaseUsername: '' }),
        await insertDatabase(queries, { databaseUsername: 'a\nb' }),
      ]).toEqual([
        null,
        null,
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
        'mcpServers_database_check',
      ]);
      expect(
        await queries.refusal(
          `INSERT INTO "mcpServers" ("userId", "name", "url", "databaseUsername")
           VALUES ($1, 'hosted_with_login', 'https://mcp.example.com/mcp', 'reader')`,
          [fixture.user],
        ),
      ).toBe('mcpServers_database_check');
    });
  },

  beforeDown: async (db) => {
    const usernameless = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "databaseKind", "databaseHost",
         "databasePort", "databaseTls")
       VALUES ($1, 'no_login', 'redis://cache.internal:6379', 'redis', 'cache.internal', 6379,
         false)`,
      [fixture.user],
    );
    await expect(
      db.migrate('2026_12_26_230000_mcp_database_username_optional', 'down'),
    ).rejects.toThrow(/1 Redis entry has no username/);
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [usernameless]);
  },

  afterDown: async (db) => {
    expect(
      await db.one(`SELECT "databaseUsername" FROM "mcpServers" WHERE "id" = $1`, [
        fixture.existing,
      ]),
    ).toEqual({ databaseUsername: 'default' });
    await db.probe(async (queries) => {
      expect(await insertDatabase(queries, {})).toBe('mcpServers_database_check');
    });
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [fixture.existing]);
  },
};

export default step;
