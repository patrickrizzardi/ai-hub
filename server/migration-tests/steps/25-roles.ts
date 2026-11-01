import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 25 (roles), the first of the role migrations (25 to 31, and 40), over two users'
 * agents, rules, a runbook and a project written before them. The steps of 26 to 31 and 40 run over
 * the same rows, `roleFixture`, seeded here.
 */

export const roleFixture = {
  userA: 0,
  userB: 0,
  agentA: 0,
  agentB: 0,
  ruleA: 0,
  ruleB: 0,
  runbookA: 0,
  project: 0,
};

const newRule = async (q: Queries, userId: number): Promise<number> =>
  q.id(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
     VALUES ($1, 'r', 'd', 'c', '{"by":"ALWAYS"}', now(), now())`,
    [userId],
  );

export const insertRole = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "roles" ("userId", "name", "createdAt", "updatedAt") VALUES ($1, $2, now(), now())`,
    [userId, name],
  );

export const tableExists = async (q: Queries, table: string): Promise<boolean> =>
  (await q.one(`SELECT to_regclass($1) AS "found"`, [`public."${table}"`]))['found'] !== null;

type FixtureKey = keyof typeof roleFixture | 'roleA' | 'roleB';

// Bug caught: a link table whose foreign keys do not carry userId, which lets one user's agent hold
// another user's role, rule or runbook with no error, invisible until someone reads it.
export const assertLinksStayWithinAUser = async (
  db: Db,
  {
    table,
    left,
    right,
    columns,
  }: { table: string; left: FixtureKey; right: FixtureKey; columns: string },
): Promise<void> => {
  await db.probe(async (q) => {
    const roleB = await insertRole(q, roleFixture.userB, `role-${table}`);
    const roleA = await insertRole(q, roleFixture.userA, `role-a-${table}`);
    const values = { ...roleFixture, roleB, roleA };
    const link = async (userId: number, leftId: number, rightId: number): Promise<string | null> =>
      q.refusal(`INSERT INTO "${table}" (${columns}, "userId") VALUES ($1, $2, $3)`, [
        leftId,
        rightId,
        userId,
      ]);
    // the left row's owner and the right row's owner differ: the key on one side fails
    expect(await link(roleFixture.userA, values[left], values[right])).toMatch(/fkey$/);
    expect(await link(roleFixture.userB, values[left], values[right])).toMatch(/fkey$/);
    if (table.endsWith('Roles')) {
      expect(await link(roleFixture.userA, values[left], roleA)).toBeNull();
    }
  });
};

// Bug caught: a down migration that fails or leaves its table behind.
export const assertTableGone =
  (table: string) =>
  async (db: Db): Promise<void> => {
    expect(await tableExists(db, table)).toBe(false);
  };

const step: Step = {
  seed: async (db) => {
    const f = roleFixture;
    f.userA = await newUser(db, 'a');
    f.userB = await newUser(db, 'b');
    f.agentA = await newAgent(db, f.userA);
    f.agentB = await newAgent(db, f.userB);
    f.ruleA = await newRule(db, f.userA);
    f.ruleB = await newRule(db, f.userB);
    f.runbookA = await db.id(
      `INSERT INTO "runbooks" ("userId", "name", "description", "content", "createdAt", "updatedAt")
       VALUES ($1, 'b', 'd', 'c', now(), now())`,
      [f.userA],
    );
    f.project = await db.id(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, 'p', '/workspaces/x', now(), now())`,
      [f.userA],
    );
  },

  // Bug caught: a unique index on the stored name rather than on lower(name), so "QA" and "qa"
  // become two roles for one user, or on the name alone so two users cannot share a name.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      await insertRole(q, roleFixture.userA, 'Front end');
      const sql = `INSERT INTO "roles" ("userId", "name", "createdAt", "updatedAt") VALUES ($1, 'FRONT END', now(), now())`;
      expect(await q.refusal(sql, [roleFixture.userA])).toBe('roles_userId_lowerName_key');
      expect(await q.refusal(sql, [roleFixture.userB])).toBeNull();
    });
  },

  afterDown: assertTableGone('roles'),
};

export default step;
