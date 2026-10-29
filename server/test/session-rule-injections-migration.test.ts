import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 19 (sessionRuleInjections, the record of which glob-triggered rules a session was
 * sent), applied to a database that already holds two users' sessions and rules, one session from
 * before sessions had owners, then rolled back and applied again. High tier (migration and data
 * integrity): each case below names the bug it catches. Run with the compose stack up: see
 * harness.ts.
 */

const TARGET = '19-session-rule-injections';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

// The id of the one row an INSERT ... RETURNING "id" made.
const insert = async (sql: string): Promise<number> => {
  const [first] = await rows(`${sql} RETURNING "id"`);
  // oxlint-disable-next-line typescript/no-unsafe-member-access -- see rows
  return Number(first.id);
};

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// Two users, each with a session and a rule, and one session with no owner (before migration 17).
const fixture: {
  users: [number, number];
  rules: [number, number];
  sessions: [string, string];
  ownerless: string;
} = {
  users: [0, 0],
  rules: [0, 0],
  sessions: [crypto.randomUUID(), crypto.randomUUID()],
  ownerless: crypto.randomUUID(),
};

const record = async (session: string, rule: number, user: number): Promise<void> => {
  await rows(
    `INSERT INTO "sessionRuleInjections" ("sessionId", "ruleId", "userId", "createdAt")
     VALUES ('${session}', ${rule}, ${user}, now())`,
  );
};

const recorded = async (): Promise<number> =>
  Number((await rows(`SELECT count(*) AS n FROM "sessionRuleInjections"`))[0].n);

const sessionCount = async (): Promise<number> =>
  Number((await rows(`SELECT count(*) AS n FROM "sessions"`))[0].n);

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  let account = 0;
  for (const i of [0, 1] as const) {
    const user = await insert(
      `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
       VALUES ('u${i}@test.local', 'x', 'u${i}', now(), now())`,
    );
    fixture.users[i] = user;
    account = await insert(
      `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
       VALUES (${user}, 't', now(), now(), now())`,
    );
    fixture.rules[i] = await insert(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES (${user}, 'r', 'd', 'c', '{"by":"GLOB","globs":["**/*.ts"]}', now(), now())`,
    );
    await rows(
      `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
       VALUES ('${fixture.sessions[i]}', ${account}, ${user}, now(), now())`,
    );
  }
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "createdAt", "updatedAt")
     VALUES ('${fixture.ownerless}', ${account}, now(), now())`,
  );
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

const [u0, u1] = [0, 1] as const;

describe('migration 19 on a database with sessions and rules', () => {
  // Bug caught: a second row for the same session and rule accepted (the once-per-session record
  // is the primary key), or a row naming one user's rule in another user's session, or in a session
  // with no owner, accepted, which would let one user's rule be recorded as sent to someone else.
  test("records a rule once per session, and only the session owner's own rule", async () => {
    await record(fixture.sessions[u0], fixture.rules[u0], fixture.users[u0]);
    await expect(
      record(fixture.sessions[u0], fixture.rules[u0], fixture.users[u0]),
    ).rejects.toThrow();
    for (const [session, rule, user] of [
      [fixture.sessions[u0], fixture.rules[u1], fixture.users[u1]],
      [fixture.sessions[u0], fixture.rules[u1], fixture.users[u0]],
      [fixture.ownerless, fixture.rules[u0], fixture.users[u0]],
    ] as const) {
      await expect(record(session, rule, user)).rejects.toThrow();
    }
    expect(await recorded()).toBe(1);
  });

  // Bug caught: a deleted session or rule leaving its rows behind (or blocking the delete).
  test('a deleted session or rule takes its rows with it', async () => {
    await record(fixture.sessions[u1], fixture.rules[u1], fixture.users[u1]);
    expect(await recorded()).toBe(2);
    await rows(`DELETE FROM "rules" WHERE "id" = ${fixture.rules[u1]}`);
    expect(await recorded()).toBe(1);
    await rows(`DELETE FROM "sessions" WHERE "id" = '${fixture.sessions[u0]}'`);
    expect(await recorded()).toBe(0);
  });

  // Bug caught: a down migration that fails, loses a session, or leaves the sessions (id, userId)
  // key behind, and an up that cannot be applied again after it.
  test('rolls back without losing a session, and applies again', async () => {
    const sessions = await sessionCount();
    await run(TARGET, 'down');
    expect(await sessionCount()).toBe(sessions);
    const keys = await rows(`SELECT 1 FROM pg_constraint WHERE conname = 'sessions_id_userId_key'`);
    expect(keys).toEqual([]);
    await run(TARGET, 'up');
    const rule = await insert(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
       VALUES (${fixture.users[u1]}, 'r2', 'd', 'c', '{"by":"GLOB","globs":["*.md"]}', now(), now())`,
    );
    await record(fixture.sessions[u1], rule, fixture.users[u1]);
    expect(await recorded()).toBe(1);
  });
});
