import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 105 (sshAccess, and the keys of hostCommands.serverId and grantId), over two users with
 * an agent each, a server of the first, and two logged commands from before it: one naming that
 * server, one naming a server and a grant that do not exist. High tier (migration; the table
 * decides which agent may run commands on a user's server): the constraints are what keep a grant
 * under another user's agent, a second live grant of one kind, a kind outside the vocabulary and a
 * grant that ends before it began; the keys are what keep the log when a server or a grant goes.
 * The server seeded here is pinned and confirmed; migration 105 also adds servers.hostKeyChangedAt
 * and widens servers_hostKey_check to hold a pin whose confirmation was withdrawn.
 */

const fixture = {
  user: 0,
  other: 0,
  agent: 0,
  otherAgent: 0,
  server: 0,
  keptCommand: 0,
  strayCommand: 0,
};

const insertCommand = (columns: string): string =>
  `INSERT INTO "hostCommands" ("userId", "level", "status", "command", ${columns})
   VALUES ($1, 'admin', 'running', 'uptime', $2, $3)`;

const grant = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    kind: 'base',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "sshAccess" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  // the stray ids are nulled so the keys can be added: nothing but a hand-made row holds one
  declares: {
    constraints: {
      'servers.servers_hostKey_check':
        'redefined: a pin is held with exactly one of hostKeyConfirmedAt and hostKeyChangedAt',
    },
    columns: {
      'hostCommands.serverId':
        'a server id that names no server is set to null so the key can be added',
      'hostCommands.grantId':
        'no grant exists before this migration, so every grant id is set to null',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user);
    fixture.otherAgent = await newAgent(db, fixture.other);
    fixture.server = await db.id(
      `INSERT INTO "servers" ("userId", "name", "host", "sshUser", "hostKey", "hostKeyConfirmedAt")
       VALUES ($1, 'build', 'build.example.com', 'deploy', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p', now())`,
      [fixture.user],
    );
    fixture.keptCommand = await db.id(
      insertCommand('"serverId", "grantId"').replace('$3)', 'NULL)'),
      [fixture.user, fixture.server],
    );
    fixture.strayCommand = await db.id(insertCommand('"serverId", "grantId"'), [
      fixture.user,
      999_999,
      888_888,
    ]);
  },

  // Bug caught: a logged command lost or rewritten beyond the stray ids; a stray id left in place
  // (the key could not have been added) or a good server id nulled; a grant under another user's
  // agent; a kind outside base and layer; two live grants of one kind for an agent (a second tool
  // user's timer winning), while a base and a layer may both be live and a revoked one never blocks
  // a new one; a grant that expires before it was made; a user's or agent's delete leaving grants.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "hostCommands"')).toBe(2);
    expect(
      await db.one(`SELECT "serverId", "grantId" FROM "hostCommands" WHERE "id" = $1`, [
        fixture.keptCommand,
      ]),
    ).toEqual({ serverId: fixture.server, grantId: null });
    expect(
      await db.one(`SELECT "serverId", "grantId" FROM "hostCommands" WHERE "id" = $1`, [
        fixture.strayCommand,
      ]),
    ).toEqual({ serverId: null, grantId: null });

    // a pinned, confirmed server stays so; the new column is empty
    expect(
      await db.one(
        `SELECT "hostKeyConfirmedAt" IS NOT NULL AS "confirmed", "hostKeyChangedAt" FROM "servers" WHERE "id" = $1`,
        [fixture.server],
      ),
    ).toEqual({ confirmed: true, hostKeyChangedAt: null });
    await db.probe(async (queries) => {
      const pin = `UPDATE "servers" SET "hostKey" = $2, "hostKeyConfirmedAt" = $3, "hostKeyChangedAt" = $4 WHERE "id" = $1`;
      const key =
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4LT2RbGSWfaf63UmhHCPUcDnIhmEybf3DYJ5SjJ17p';
      const now = new Date();
      // changed: the old pin kept, the confirmation withdrawn
      expect(await queries.refusal(pin, [fixture.server, key, null, now])).toBeNull();
      // both times at once, a time with no pin, a pin with no time
      expect(await queries.refusal(pin, [fixture.server, key, now, now])).toBe(
        'servers_hostKey_check',
      );
      expect(await queries.refusal(pin, [fixture.server, null, null, now])).toBe(
        'servers_hostKey_check',
      );
      expect(await queries.refusal(pin, [fixture.server, null, now, null])).toBe(
        'servers_hostKey_check',
      );
      expect(await queries.refusal(pin, [fixture.server, key, null, null])).toBe(
        'servers_hostKey_check',
      );
      expect(await queries.refusal(pin, [fixture.server, null, null, null])).toBeNull();
    });

    await db.probe(async (queries) => {
      expect(await grant(queries)).toBeNull();
      expect(await grant(queries, { kind: 'layer' })).toBeNull();
      expect(await grant(queries)).toBe('sshAccess_agent_kind_unrevoked');
      expect(await grant(queries, { kind: 'layer' })).toBe('sshAccess_agent_kind_unrevoked');
      expect(await grant(queries, { kind: 'forever' })).toBe('sshAccess_kind_check');
      expect(await grant(queries, { agentId: fixture.otherAgent })).toBe('sshAccess_agent_fkey');
      expect(await grant(queries, { agentId: 0, userId: 0 })).toBe('sshAccess_agent_fkey');
      expect(
        await grant(queries, {
          agentId: fixture.otherAgent,
          userId: fixture.other,
          expiresAt: new Date(Date.now() - 60_000),
        }),
      ).toBe('sshAccess_expiresAt_check');
      // revoking the base lets the agent have a new base; the layer is a different kind
      await queries.rows(
        `UPDATE "sshAccess" SET "revokedAt" = now() WHERE "agentId" = $1 AND "kind" = 'base'`,
        [fixture.agent],
      );
      expect(await grant(queries)).toBeNull();
    });

    await db.probe(async (queries) => {
      const grantId = await queries.id(
        `INSERT INTO "sshAccess" ("userId", "agentId", "kind") VALUES ($1, $2, 'base')`,
        [fixture.user, fixture.agent],
      );
      await queries.rows(`UPDATE "hostCommands" SET "grantId" = $1 WHERE "id" = $2`, [
        grantId,
        fixture.keptCommand,
      ]);
      expect(
        await queries.refusal(insertCommand('"serverId", "grantId"'), [fixture.user, 0, 1]),
      ).toBe('hostCommands_serverId_check');
      expect(
        await queries.refusal(insertCommand('"serverId", "grantId"'), [
          fixture.user,
          123_456,
          null,
        ]),
      ).toBe('hostCommands_server_fkey');
      expect(
        await queries.refusal(insertCommand('"grantId", "serverId"'), [
          fixture.user,
          123_456,
          null,
        ]),
      ).toBe('hostCommands_grant_fkey');
      // the log outlives the server, the grant, the agent and its grants
      await queries.rows(`DELETE FROM "sshAccess" WHERE "id" = $1`, [grantId]);
      await queries.rows(`DELETE FROM "servers" WHERE "id" = $1`, [fixture.server]);
      expect(
        await queries.one(`SELECT "serverId", "grantId" FROM "hostCommands" WHERE "id" = $1`, [
          fixture.keptCommand,
        ]),
      ).toEqual({ serverId: null, grantId: null });
      expect(await queries.count('SELECT count(*)::int AS "n" FROM "hostCommands"')).toBe(2);
    });

    await db.probe(async (queries) => {
      await grant(queries);
      await grant(queries, { kind: 'layer' });
      await queries.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(await queries.count('SELECT count(*)::int AS "n" FROM "sshAccess"')).toBe(0);
      await grant(queries, { agentId: fixture.otherAgent, userId: fixture.other });
      await queries.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.other]);
      expect(await queries.count('SELECT count(*)::int AS "n" FROM "sshAccess"')).toBe(0);
    });
  },

  // the server is left in the changed state, which the old constraint cannot hold
  beforeDown: async (db) => {
    await db.rows(
      `UPDATE "servers" SET "hostKeyConfirmedAt" = NULL, "hostKeyChangedAt" = now() WHERE "id" = $1`,
      [fixture.server],
    );
  },

  // Bug caught: a rollback that leaves the table, a key or the column behind, that loses a logged
  // command, or that fails on a server whose pin was withdrawn (it must come back unpinned, not
  // confirmed). The server goes after: migration 104's down refuses while one exists.
  afterDown: async (db) => {
    expect(
      await db.one(`SELECT "hostKey", "hostKeyConfirmedAt" FROM "servers" WHERE "id" = $1`, [
        fixture.server,
      ]),
    ).toEqual({ hostKey: null, hostKeyConfirmedAt: null });
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'servers' AND "column_name" = 'hostKeyChangedAt'`,
      ),
    ).toBe(0);
    await db.rows(`DELETE FROM "servers" WHERE "id" = $1`, [fixture.server]);
    expect(await db.rows(`SELECT to_regclass('"sshAccess"') AS "t"`)).toEqual([{ t: null }]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_constraint" WHERE "conname" IN ('hostCommands_server_fkey', 'hostCommands_grant_fkey')`,
      ),
    ).toBe(0);
    expect(
      await db.count('SELECT count(*)::int AS "n" FROM "hostCommands" WHERE "userId" = $1', [
        fixture.user,
      ]),
    ).toBe(2);
  },
};

export default step;
