import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 150 (mcpServers.sshServerId, sshPort, sshPath): an MCP server that runs on one of the
 * owner's SSH servers. High tier (migration; the checks decide where the hub may send plain http
 * and which user's server may be tunnelled to). The up redefines the url check, so the https-only
 * rule of every other row must survive it.
 */

const fixture = { user: 0, other: 0, mcp: 0, sshServer: 0, otherSshServer: 0 };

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

const tunnelled = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  sshServerId: fixture.sshServer,
  sshPort: 8000,
  sshPath: '/mcp',
  url: 'http://127.0.0.1:8000/mcp',
  ...fields,
});

const step: Step = {
  declares: {
    constraints: {
      'mcpServers.mcpServers_url_check':
        'widened: https for a server that is not tunnelled, the loopback http address of the SSH server for one that is',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'tunnel owner');
    fixture.other = await newUser(db, 'tunnel other');
    fixture.sshServer = await db.id(
      `INSERT INTO "servers" ("userId", "name", "host", "sshUser") VALUES ($1, 'win', 'win.example.com', 'me')`,
      [fixture.user],
    );
    fixture.otherSshServer = await db.id(
      `INSERT INTO "servers" ("userId", "name", "host", "sshUser") VALUES ($1, 'theirs', 'x.example.com', 'me')`,
      [fixture.other],
    );
    fixture.mcp = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url") VALUES ($1, 'hosted', 'https://mcp.example.com/mcp')`,
      [fixture.user],
    );
  },

  // Bug caught: the hosted server from before gaining ssh fields; plain http (or any other
  // address) allowed for a server that is not tunnelled; a tunnelled url that is not exactly the
  // loopback port and path (the hub would send requests, key headers included, to some other host);
  // half the ssh fields; a port or path out of range; another user's SSH server tunnelled to; an
  // SSH server deleted from under its MCP server; a key on a tunnelled server.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "sshServerId", "sshPort", "sshPath" FROM "mcpServers" WHERE "id" = $1`, [
        fixture.mcp,
      ]),
    ).toEqual({ sshServerId: null, sshPort: null, sshPath: null });
    await db.probe(async (queries) => {
      const secret = await queries.id(
        `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
           "multiline", "createdAt", "updatedAt")
         VALUES ($1, 'mcp', 'k', $2, $3, 1, false, now(), now())`,
        [fixture.user, Buffer.alloc(20, 2), Buffer.alloc(12, 1)],
      );
      expect([
        await insertMcp(queries, tunnelled()),
        await insertMcp(queries, tunnelled({ sshPort: 65_535, url: 'http://127.0.0.1:65535/mcp' })),
        await insertMcp(queries, { url: 'http://127.0.0.1:8000/mcp' }),
        await insertMcp(queries, tunnelled({ url: 'http://127.0.0.1:8001/mcp' })),
        await insertMcp(queries, tunnelled({ url: 'http://evil.example.com:8000/mcp' })),
        await insertMcp(queries, tunnelled({ url: 'https://mcp.example.com/mcp' })),
        await insertMcp(queries, tunnelled({ sshPort: null })),
        await insertMcp(queries, tunnelled({ sshPort: 0, url: 'http://127.0.0.1:0/mcp' })),
        await insertMcp(queries, tunnelled({ sshPort: 65_536, url: 'http://127.0.0.1:65536/mcp' })),
        await insertMcp(queries, tunnelled({ sshPath: 'mcp', url: 'http://127.0.0.1:8000mcp' })),
        await insertMcp(
          queries,
          tunnelled({ sshPath: '/m cp', url: 'http://127.0.0.1:8000/m cp' }),
        ),
        await insertMcp(
          queries,
          tunnelled({ sshPath: '/mcp?x=1', url: 'http://127.0.0.1:8000/mcp?x=1' }),
        ),
        await insertMcp(queries, tunnelled({ sshServerId: fixture.otherSshServer })),
        await insertMcp(queries, tunnelled({ secretId: secret, secretKind: 'mcp' })),
      ]).toEqual([
        null,
        null,
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_url_check',
        'mcpServers_ssh_check',
        'mcpServers_ssh_check',
        'mcpServers_ssh_check',
        'mcpServers_ssh_check',
        'mcpServers_ssh_check',
        'mcpServers_ssh_check',
        'mcpServers_sshServer_fkey',
        'mcpServers_sshNoSignIn_check',
      ]);
      expect(await insertMcp(queries, tunnelled({ name: 'kept' }))).toBeNull();
      expect(
        await queries.refusal(`DELETE FROM "servers" WHERE "id" = $1`, [fixture.sshServer]),
      ).toBe('mcpServers_sshServer_fkey');
    });
  },

  // A down with an MCP server on an SSH server refuses with the count; with none it runs.
  beforeDown: async (db) => {
    const tunnelledId = await db.id(
      `INSERT INTO "mcpServers" ("userId", "name", "url", "sshServerId", "sshPort", "sshPath")
       VALUES ($1, 'on_win', 'http://127.0.0.1:8000/mcp', $2, 8000, '/mcp')`,
      [fixture.user, fixture.sshServer],
    );
    await expect(db.migrate('150-mcp-over-ssh', 'down')).rejects.toThrow(
      /1 MCP server runs on an SSH server/,
    );
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [tunnelledId]);
  },

  // Bug caught: a down that leaves a column behind, loses the hosted server, or leaves a url check
  // that lets plain http in.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'mcpServers' AND "column_name" IN ('sshServerId', 'sshPort', 'sshPath')`,
      ),
    ).toBe(0);
    expect(await db.one(`SELECT "url" FROM "mcpServers" WHERE "id" = $1`, [fixture.mcp])).toEqual({
      url: 'https://mcp.example.com/mcp',
    });
    expect(await insertMcp(db, { url: 'http://127.0.0.1:8000/mcp' })).toBe('mcpServers_url_check');
    // the older downs (129's, 104's) refuse while an MCP server or a server remains
    await db.rows(`DELETE FROM "mcpServers" WHERE "id" = $1`, [fixture.mcp]);
    await db.rows(`DELETE FROM "servers" WHERE "id" IN ($1, $2)`, [
      fixture.sshServer,
      fixture.otherSshServer,
    ]);
  },
};

export default step;
