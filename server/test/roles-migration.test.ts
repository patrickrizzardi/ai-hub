import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migrations 25 to 31 and 40 (roles, their three link tables, the two exclusion tables, a project's
 * clone status and an agent's description), applied to a database that already holds two users' agents, rules, runbooks and
 * projects, then rolled back and applied again. High tier (migration and data integrity): each case
 * names the bug it catches. Run with the compose stack up: see harness.ts.
 */

const FIRST = '25-roles';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');
let names: Array<string> = [];
const ids = {
  userA: 0,
  userB: 0,
  agentA: 0,
  agentB: 0,
  ruleA: 0,
  ruleB: 0,
  runbookA: 0,
  project: 0,
};

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// the names this suite applies and reverts: 25 to 31 and 40 (32 to 39 are session, run and org chart migrations)
const OURS = [
  '25-roles',
  '26-agent-roles',
  '27-rule-roles',
  '28-runbook-roles',
  '29-agent-rule-exclusions',
  '30-agent-runbook-exclusions',
  '31-project-status',
  '40-agent-description',
];
const ours = (): Array<string> => names.filter((name) => OURS.includes(name));

const applyAll = async (): Promise<void> => {
  for (const name of ours()) await run(name, 'up');
};

const revertAll = async (): Promise<void> => {
  for (const name of ours().reverse()) await run(name, 'down');
};

const tableExists = async (table: string): Promise<boolean> =>
  (await rows(`SELECT to_regclass('public."${table}"') AS found`))[0].found !== null;

const insertUser = async (email: string): Promise<number> =>
  (
    await rows(
      `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
       VALUES ('${email}', 'x', 'u', now(), now()) RETURNING "id"`,
    )
  )[0].id;

const insertAgent = async (userId: number): Promise<number> =>
  (
    await rows(
      `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort", "createdAt", "updatedAt")
       VALUES (${userId}, 'a', '', 'haiku', 'low', now(), now()) RETURNING "id"`,
    )
  )[0].id;

const insertRule = async (userId: number): Promise<number> =>
  (
    await rows(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES (${userId}, 'r', 'd', 'c', '{"by":"ALWAYS"}', now(), now()) RETURNING "id"`,
    )
  )[0].id;

const insertRole = async (userId: number, name: string): Promise<number> =>
  (
    await rows(
      `INSERT INTO "roles" ("userId", "name", "createdAt", "updatedAt")
       VALUES (${userId}, '${name}', now(), now()) RETURNING "id"`,
    )
  )[0].id;

// the rejection a statement gets from the database, or null when it was accepted
const rejection = async (sql: string): Promise<string | null> => {
  try {
    await db.sequelize.transaction(async (transaction: Transaction) =>
      db.sequelize.query(sql, { transaction }),
    );
    return null;
  } catch (error) {
    return String((error as { parent?: { constraint?: string } }).parent?.constraint ?? error);
  }
};

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  names = await migrations.listMigrations();
  for (const name of names) {
    if (name === FIRST) break;
    await run(name, 'up');
  }
  ids.userA = await insertUser('a@test.local');
  ids.userB = await insertUser('b@test.local');
  ids.agentA = await insertAgent(ids.userA);
  ids.agentB = await insertAgent(ids.userB);
  ids.ruleA = await insertRule(ids.userA);
  ids.ruleB = await insertRule(ids.userB);
  ids.runbookA = (
    await rows(
      `INSERT INTO "runbooks" ("userId", "name", "description", "content", "createdAt", "updatedAt")
       VALUES (${ids.userA}, 'b', 'd', 'c', now(), now()) RETURNING "id"`,
    )
  )[0].id;
  ids.project = (
    await rows(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES (${ids.userA}, 'p', '/workspaces/x', now(), now()) RETURNING "id"`,
    )
  )[0].id;
  await applyAll();
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migrations 25 to 31 and 40 on a database with data', () => {
  // Bug caught: the status column added with no default or a wrong one, so every project that
  // exists today reads as cloning (never launchable) or has no status at all.
  test('every existing project is ready, with no failure, and the rest of the data is untouched', async () => {
    expect(await rows(`SELECT "status", "failure" FROM "projects"`)).toEqual([
      { status: 'ready', failure: null },
    ]);
    expect(await rows(`SELECT count(*)::int AS n FROM "agents"`)).toEqual([{ n: 2 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM "rules"`)).toEqual([{ n: 2 }]);
  });

  // Bug caught: the description column added not null or with a default, so every agent that exists
  // today reads as described (or the migration fails on them), or one that holds more than the
  // 255 characters a rule's or runbook's description does.
  test('every existing agent has no description, and one holds at most 255 characters', async () => {
    expect(await rows(`SELECT "description" FROM "agents" ORDER BY "id"`)).toEqual([
      { description: null },
      { description: null },
    ]);
    const set = (text: string): string =>
      `UPDATE "agents" SET "description" = '${text}' WHERE "id" = ${ids.agentA}`;
    expect(await rejection(set('x'.repeat(255)))).toBeNull();
    expect(await rejection(set('x'.repeat(256)))).not.toBeNull();
    await rows(set('Runs one phase'));
  });

  // Bug caught: a link table whose foreign keys do not carry userId, which lets one user's agent
  // hold another user's role, rule or runbook with no error, invisible until someone reads it.
  test.each([
    ['agentRoles', 'agentA', 'roleB', '"agentId", "roleId"'],
    ['ruleRoles', 'ruleA', 'roleB', '"ruleId", "roleId"'],
    ['runbookRoles', 'runbookA', 'roleB', '"runbookId", "roleId"'],
    ['agentRuleExclusions', 'agentA', 'ruleB', '"agentId", "ruleId"'],
    ['agentRunbookExclusions', 'agentB', 'runbookA', '"agentId", "runbookId"'],
  ] as const)(
    '%s refuses a link across users and accepts one within a user',
    async (table, left, right, columns) => {
      const roleB = await insertRole(ids.userB, `role-${table}`);
      const roleA = await insertRole(ids.userA, `role-a-${table}`);
      const values = { ...ids, roleB, roleA };
      const sql = (userId: number, leftId: number, rightId: number): string =>
        `INSERT INTO "${table}" (${columns}, "userId") VALUES (${leftId}, ${rightId}, ${userId})`;
      // the left row's owner and the right row's owner differ: the key on one side fails
      expect(await rejection(sql(ids.userA, values[left], values[right]))).toMatch(/fkey$/);
      expect(await rejection(sql(ids.userB, values[left], values[right]))).toMatch(/fkey$/);
      if (table.endsWith('Roles')) {
        expect(await rejection(sql(ids.userA, values[left], roleA))).toBeNull();
      }
    },
  );

  // Bug caught: a unique index on the stored name rather than on lower(name), so "QA" and "qa"
  // become two roles for one user, or on the name alone so two users cannot share a name.
  test('role names are unique per user ignoring case', async () => {
    await insertRole(ids.userA, 'Front end');
    expect(
      await rejection(
        `INSERT INTO "roles" ("userId", "name", "createdAt", "updatedAt") VALUES (${ids.userA}, 'FRONT END', now(), now())`,
      ),
    ).toBe('roles_userId_lowerName_key');
    expect(
      await rejection(
        `INSERT INTO "roles" ("userId", "name", "createdAt", "updatedAt") VALUES (${ids.userB}, 'FRONT END', now(), now())`,
      ),
    ).toBeNull();
  });

  // Bug caught: deleting a role leaving link rows behind (a ghost role on an agent), or deleting an
  // agent's exclusions along with it (an exclusion is the agent's own choice, tied to no role).
  test('deleting a role removes its links and keeps exclusions', async () => {
    const role = await insertRole(ids.userA, 'Doomed');
    await rows(
      `INSERT INTO "agentRoles" ("agentId", "roleId", "userId") VALUES (${ids.agentA}, ${role}, ${ids.userA})`,
    );
    await rows(
      `INSERT INTO "ruleRoles" ("ruleId", "roleId", "userId") VALUES (${ids.ruleA}, ${role}, ${ids.userA})`,
    );
    await rows(
      `INSERT INTO "agentRuleExclusions" ("agentId", "ruleId", "userId") VALUES (${ids.agentA}, ${ids.ruleA}, ${ids.userA})`,
    );
    await rows(`DELETE FROM "roles" WHERE "id" = ${role}`);
    expect(
      await rows(`SELECT count(*)::int AS n FROM "agentRoles" WHERE "roleId" = ${role}`),
    ).toEqual([{ n: 0 }]);
    expect(
      await rows(`SELECT count(*)::int AS n FROM "ruleRoles" WHERE "roleId" = ${role}`),
    ).toEqual([{ n: 0 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM "agentRuleExclusions"`)).toEqual([{ n: 1 }]);
  });

  // Bug caught: a status or failure the application could write inconsistently, a failed clone
  // with no reason or a ready one still carrying a failure.
  test('a project status is one of three values and failure is set exactly when it failed', async () => {
    const set = (status: string, failure: string): string =>
      `UPDATE "projects" SET "status" = '${status}', "failure" = ${failure} WHERE "id" = ${ids.project}`;
    expect(await rejection(set('weird', 'NULL'))).toBe('projects_status_check');
    expect(await rejection(set('failed', 'NULL'))).toBe('projects_failure_check');
    expect(await rejection(set('ready', "'why'"))).toBe('projects_failure_check');
    expect(await rejection(set('failed', "'why'"))).toBeNull();
    expect(await rejection(set('ready', 'NULL'))).toBeNull();
  });

  // Bug caught: a down migration that fails or leaves a table, column or constraint behind, an up
  // that cannot be applied again after it, and a rollback that touches data the migrations do not own.
  test('rolls back completely, keeps the older data, and applies again', async () => {
    await revertAll();
    for (const table of [
      'roles',
      'agentRoles',
      'ruleRoles',
      'runbookRoles',
      'agentRuleExclusions',
      'agentRunbookExclusions',
    ]) {
      expect(await tableExists(table)).toBe(false);
    }
    const columns = await rows(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'projects' AND column_name IN ('status', 'failure')`,
    );
    expect(columns).toEqual([]);
    expect(
      await rows(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'agents' AND column_name = 'description'`,
      ),
    ).toEqual([]);
    expect(await rows(`SELECT count(*)::int AS n FROM "agents"`)).toEqual([{ n: 2 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM "projects"`)).toEqual([{ n: 1 }]);

    await applyAll();
    expect(await rows(`SELECT "status" FROM "projects"`)).toEqual([{ status: 'ready' }]);
    expect(await tableExists('agentRoles')).toBe(true);
    expect(await rows(`SELECT "description" FROM "agents" ORDER BY "id"`)).toEqual([
      { description: null },
      { description: null },
    ]);
  });
});
