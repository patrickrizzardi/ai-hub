import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 108 (sshAccess.level), over a user with a live base grant and a live layer from before
 * it. High tier (migration; the level decides whether an agent may run free commands): existing
 * grants must come out as admin, as they were, and no grant may exist without a level of the
 * vocabulary.
 */

const fixture = { user: 0, agent: 0, baseId: 0, layerId: 0, requestId: 0, ruleId: 0 };

const requestOf = (level: string | null): string =>
  JSON.stringify({
    name: 'SSH access for 4 hours',
    agentId: 0,
    agentName: 'a',
    hours: 4,
    ...(level === null ? {} : { level }),
    atRequest: {
      effective: { kind: null, expiresAt: null },
      base: { kind: null, expiresAt: null },
    },
    chatUntil: null,
  });

const grant = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    kind: 'base',
    level: 'observe',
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
  declares: {
    columns: {
      'libraryChanges.proposed': 'a stored SSH access request gains level admin, what it asked for',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'level-owner');
    fixture.agent = await newAgent(db, fixture.user);
    fixture.baseId = await db.id(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind") VALUES ($1, $2, 'base')`,
      [fixture.user, fixture.agent],
    );
    fixture.layerId = await db.id(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind") VALUES ($1, $2, 'layer')`,
      [fixture.user, fixture.agent],
    );
    fixture.requestId = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'sshAccess', 'create', $3, 'to read the logs')`,
      [fixture.user, fixture.agent, requestOf(null)],
    );
    fixture.ruleId = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'rule', 'create', '{"name":"Style"}', 'why')`,
      [fixture.user, fixture.agent],
    );
  },

  // Bug caught: an existing grant that is not admin afterwards (an agent that had the free ssh tool
  // losing or narrowing it, or worse a column left null); a grant with no level, or one outside
  // observe and admin; a default that lets a writer forget the level.
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "sshAccess" WHERE "id" IN ($1, $2) AND "level" = 'admin'`,
        [fixture.baseId, fixture.layerId],
      ),
    ).toBe(2);
    // a waiting request keeps its other fields and asks for admin; a request of another kind is untouched
    expect(
      await db.one(`SELECT "proposed" FROM "libraryChanges" WHERE "id" = $1`, [fixture.requestId]),
    ).toEqual({ proposed: JSON.parse(requestOf('admin')) });
    expect(
      await db.one(`SELECT "proposed" FROM "libraryChanges" WHERE "id" = $1`, [fixture.ruleId]),
    ).toEqual({ proposed: { name: 'Style' } });
    await db.probe(async (queries) => {
      await queries.rows(`UPDATE "sshAccess" SET "revokedAt" = now() WHERE "agentId" = $1`, [
        fixture.agent,
      ]);
      expect(await grant(queries)).toBeNull();
      expect(await grant(queries, { kind: 'layer', level: 'admin' })).toBeNull();
      expect(
        await queries.refusal(
          `INSERT INTO "sshAccess" ("userId", "agentId", "kind") VALUES ($1, $2, 'base')`,
          [fixture.user, fixture.agent],
        ),
      ).toContain('null value in column "level"');
      expect(await grant(queries, { level: 'root' })).toBe('sshAccess_level_check');
    });
  },

  // an observe grant is live when the down runs
  beforeDown: async (db) => {
    await db.rows(`UPDATE "sshAccess" SET "revokedAt" = now() WHERE "agentId" = $1`, [
      fixture.agent,
    ]);
    await db.rows(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level") VALUES ($1, $2, 'base', 'observe')`,
      [fixture.user, fixture.agent],
    );
  },

  // Bug caught: a request that keeps level after the rollback; a rollback that turns a live observe grant into a live grant of the free ssh tool
  // (the down must end it), or that leaves the column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "sshAccess" WHERE "agentId" = $1 AND "revokedAt" IS NULL`,
        [fixture.agent],
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sshAccess' AND "column_name" = 'level'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "proposed" FROM "libraryChanges" WHERE "id" = $1`, [fixture.requestId]),
    ).toEqual({ proposed: JSON.parse(requestOf(null)) });
  },
};

export default step;
