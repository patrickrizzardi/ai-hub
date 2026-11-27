import { expect, onTestFinished, spyOn } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 129 (mcpServers, agentMcpServers, and the `mcp` secret kind), over a user with an
 * agent and a git secret, and a second user. High tier (migration; these rows decide where an
 * agent's calls and an API key go, and a join row must not cross users). Two existing checks are
 * redefined (secrets' kind, secretEvents' kind), declared below; nothing that exists loses a row or
 * a value.
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, secretBefore: 0 };
const NONCE = Buffer.alloc(12, 1);

// what the down prints, caught from beforeDown to afterDown
let warned: Array<string> | null = null;

const catchWarnings = (): void => {
  const lines: Array<string> = [];
  const spy = spyOn(console, 'warn').mockImplementation((...args: Array<unknown>) => {
    lines.push(String(args[0]));
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  warned = lines;
};

const secretOf = async (queries: Queries, userId: number, kind = 'mcp'): Promise<number> =>
  queries.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 1, false, now(), now())`,
    [userId, kind, `key ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE],
  );

const insertServer = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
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
  declares: {
    constraints: {
      'secrets.secrets_kind_check': "widened to take 'mcp'",
      'secretEvents.secretEvents_kind_check': "widened to take 'mcp'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'uses mcp');
    fixture.otherAgent = await newAgent(db, fixture.other, 'theirs');
    fixture.secretBefore = await db.id(
      `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
         "multiline", "createdAt", "updatedAt")
       VALUES ($1, 'git', 'GitHub token', $2, $3, 1, false, now(), now())`,
      [fixture.user, Buffer.alloc(20, 3), NONCE],
    );
  },

  // Bug caught: the secret and agent from before changed; a name that is not a tool prefix (capital,
  // leading digit, 32 characters, `hub`, a double underscore); a url that is not https, holds
  // user:password, a space or nothing; a second server of one user and name; a key that is another
  // user's secret or not of kind mcp; one key shared by two servers; the key's secret deletable
  // while its server stands; a Test result without its time; an attachment across users, or one that
  // survives its agent or its server; a user's delete leaving servers behind.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "kind", "name" FROM "secrets" WHERE "id" = $1`, [fixture.secretBefore]),
    ).toEqual({ kind: 'git', name: 'GitHub token' });
    await db.probe(async (queries) => {
      expect(await insertServer(queries, { name: 'meshy' })).toBeNull();
      expect([
        await insertServer(queries, { name: 'meshy' }),
        await insertServer(queries, { name: 'Meshy' }),
        await insertServer(queries, { name: '1meshy' }),
        await insertServer(queries, { name: 'a'.repeat(32) }),
        await insertServer(queries, { name: 'hub' }),
        await insertServer(queries, { name: 'a__b' }),
        await insertServer(queries, { name: 'a-b' }),
        await insertServer(queries, { url: 'http://mcp.example.com/mcp' }),
        await insertServer(queries, { url: 'https://user:pass@mcp.example.com/mcp' }),
        await insertServer(queries, { url: 'https://mcp.example.com/a b' }),
        await insertServer(queries, { url: 'https://' }),
        await insertServer(queries, { testedAt: new Date() }),
        await insertServer(queries, { userId: 0 }),
      ]).toEqual([
        'mcpServers_userId_name_key',
        'mcpServers_name_check',
        'mcpServers_name_check',
        'mcpServers_name_check',
        'mcpServers_name_check',
        'mcpServers_name_check',
        'mcpServers_name_check',
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_test_check',
        'mcpServers_user_fkey',
      ]);
      expect(
        await insertServer(queries, { name: 'tail', url: 'https://h.example.com' }),
      ).toBeNull();
      const mine = await secretOf(queries, fixture.user);
      const theirs = await secretOf(queries, fixture.other);
      const typed = await secretOf(queries, fixture.user, 'model');
      expect([
        await insertServer(queries, { secretId: theirs }),
        await insertServer(queries, { secretId: typed }),
        await insertServer(queries, { secretId: mine }),
        await insertServer(queries, { secretId: mine }),
      ]).toEqual([
        'mcpServers_secret_fkey',
        'mcpServers_secret_fkey',
        null,
        'mcpServers_secretId_key',
      ]);
      expect(await queries.refusal(`DELETE FROM "secrets" WHERE "id" = $1`, [mine])).toBe(
        'mcpServers_secret_fkey',
      );
      expect(
        await queries.refusal(
          `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name")
           VALUES ($1, $2, 'mcp', 'created', 'MCP server 1 key')`,
          [fixture.user, mine],
        ),
      ).toBeNull();
    });
    await db.probe(async (queries) => {
      const server = await queries.id(
        `INSERT INTO "mcpServers" ("userId", "name", "url") VALUES ($1, 'one', 'https://a.example.com')`,
        [fixture.user],
      );
      const link = async (agent: number, user: number): Promise<string | null> =>
        queries.refusal(
          `INSERT INTO "agentMcpServers" ("agentId", "mcpServerId", "userId") VALUES ($1, $2, $3)`,
          [agent, server, user],
        );
      expect([
        await link(fixture.agent, fixture.user),
        await link(fixture.agent, fixture.user),
        await link(fixture.otherAgent, fixture.user),
        await link(fixture.otherAgent, fixture.other),
      ]).toEqual([
        null,
        'agentMcpServers_pkey',
        'agentMcpServers_agent_fkey',
        'agentMcpServers_mcpServer_fkey',
      ]);
      const count = `SELECT count(*)::int AS "n" FROM "agentMcpServers" WHERE "mcpServerId" = $1`;
      await queries.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(await queries.count(count, [server])).toBe(0);
    });
    await db.probe(async (queries) => {
      const server = await queries.id(
        `INSERT INTO "mcpServers" ("userId", "name", "url") VALUES ($1, 'two', 'https://a.example.com')`,
        [fixture.user],
      );
      await queries.rows(
        `INSERT INTO "agentMcpServers" ("agentId", "mcpServerId", "userId") VALUES ($1, $2, $3)`,
        [fixture.agent, server, fixture.user],
      );
      await queries.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [server]);
      expect(
        await queries.count(
          `SELECT count(*)::int AS "n" FROM "agentMcpServers" WHERE "agentId" = $1`,
          [fixture.agent],
        ),
      ).toBe(0);
      await queries.rows(
        `INSERT INTO "mcpServers" ("userId", "name", "url") VALUES ($1, 'three', 'https://a.example.com')`,
        [fixture.user],
      );
      await queries.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      expect(
        await queries.count(`SELECT count(*)::int AS "n" FROM "mcpServers" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBe(0);
    });
  },

  // A down with a server left refuses with the count and a stray mcp secret refuses too; with
  // neither it runs, printing how many change log lines of the kind it deletes.
  beforeDown: async (db) => {
    const server = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url") VALUES ($1, 'rollback', 'https://a.example.com')`,
      [fixture.user],
    );
    await expect(db.migrate('129-mcp-servers', 'down')).rejects.toThrow(
      /1 MCP server holds its stored API key/,
    );
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [server]);
    const secret = await secretOf(db, fixture.user);
    await expect(db.migrate('129-mcp-servers', 'down')).rejects.toThrow(
      /1 MCP secret remains with no server row/,
    );
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [secret]);
    await db.rows(
      `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name")
       VALUES ($1, NULL, 'mcp', 'created', 'MCP server 1 key')`,
      [fixture.user],
    );
    catchWarnings();
  },

  // Bug caught: a down that fails, leaves the tables or the widened checks behind, or takes the
  // secrets and agents that were there.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('mcpServers', 'agentMcpServers')`,
      ),
    ).toBe(0);
    expect(await secretOf(db, fixture.user).catch(() => 'refused')).toBe('refused');
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "secrets" WHERE "id" = $1`, [
        fixture.secretBefore,
      ]),
    ).toBe(1);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "agents" WHERE "id" = $1`, [fixture.agent]),
    ).toBe(1);
    // the older steps' downs (69's) count the secrets that stay, so this one's leaves too
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [fixture.secretBefore]);
    expect(warned?.some((line) => line.includes('1 change log line of kind'))).toBe(true);
  },
};

export default step;
