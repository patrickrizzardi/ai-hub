import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 133 (toolchain requests: libraryChanges kind toolchain), over two users with an agent each, and a
 * pending rule request from before it. High tier (migration; what an approval of a request may
 * write is decided by these rows): the constraints keep a toolchain request a create, a kind outside
 * the list out, and an opt-out under another user's agent.
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, request: 0 };

const TOOLCHAIN_REQUEST = JSON.stringify({
  name: 'Rust 1.98.1 for project p',
  agentId: 0,
  agentName: 'a',
  projectId: 1,
  projectName: 'p',
  toolchain: 'rust',
  toolchainLabel: 'Rust',
  version: '1.98.1',
});

const request = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    kind: 'toolchain',
    operation: 'create',
    proposed: TOOLCHAIN_REQUEST,
    reason: 'to build the crate',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "libraryChanges" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_kind_check': "widened to take 'toolchain'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user);
    fixture.otherAgent = await newAgent(db, fixture.other);
    fixture.request = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'rule', 'create', '{"name":"Style"}', 'why')`,
      [fixture.user, fixture.agent],
    );
  },

  // Bug caught: an existing request lost or changed; a toolchain request that is an update or a
  // delete; a kind outside the list still accepted; an opt-out for another user's agent, or a second
  // for one agent, or one that outlives its agent or user.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "kind", "status" FROM "libraryChanges" WHERE "id" = $1`, [
        fixture.request,
      ]),
    ).toEqual({ kind: 'rule', status: 'pending' });

    await db.probe(async (queries) => {
      expect(await request(queries)).toBeNull();
      expect(
        await request(queries, { operation: 'update', targetId: 1, base: TOOLCHAIN_REQUEST }),
      ).toBe('libraryChanges_toolchain_create_only');
      expect(
        await request(queries, { operation: 'delete', targetId: 1, base: TOOLCHAIN_REQUEST }),
      ).not.toBeNull();
      expect(await request(queries, { kind: 'toolchains' })).toBe('libraryChanges_kind_check');
    });

    await db.probe(async (queries) => {
      const optOut = async (agentId: number, userId: number): Promise<string | null> =>
        queries.refusal(
          `INSERT INTO "toolchainRequestOptOuts" ("agentId", "userId") VALUES ($1, $2)`,
          [agentId, userId],
        );
      expect(await optOut(fixture.agent, fixture.user)).toBeNull();
      expect(await optOut(fixture.agent, fixture.user)).toBe('toolchainRequestOptOuts_pkey');
      // an agent of another user
      expect(await optOut(fixture.otherAgent, fixture.user)).toBe(
        'toolchainRequestOptOuts_agent_fkey',
      );
      expect(await optOut(fixture.otherAgent, fixture.other)).toBeNull();
      await queries.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(
        await queries.count('SELECT count(*)::int AS "n" FROM "toolchainRequestOptOuts"'),
      ).toBe(1);
      await queries.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.other]);
      expect(
        await queries.count('SELECT count(*)::int AS "n" FROM "toolchainRequestOptOuts"'),
      ).toBe(0);
    });
  },

  // a request of the new kind exists, which the old code cannot hold
  beforeDown: async (db) => {
    await db.rows(
      `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
       VALUES ($1, 'toolchain', 'create', $2, 'why')`,
      [fixture.user, TOOLCHAIN_REQUEST],
    );
  },

  // Bug caught: a rollback that keeps a request of the new kind (the old constraint would refuse it)
  // or touches a request of another kind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "libraryChanges" WHERE "id" = $1 AND "kind" = 'rule'`,
        [fixture.request],
      ),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "libraryChanges" WHERE "kind" = 'toolchain'`,
      ),
    ).toBe(0);
    expect(await db.rows(`SELECT to_regclass('"toolchainRequestOptOuts"') AS "t"`)).toEqual([
      { t: null },
    ]);
  },
};

export default step;
