import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 23 (sessions.parentSessionId, which session dispatched which), applied to a database
 * that already holds two users' sessions and one session from before sessions had owners, then
 * rolled back and applied again. High tier (migration and data integrity): each case names the bug
 * it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '23-session-parents';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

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

const fixture = {
  users: [0, 0],
  accounts: [0, 0],
  roots: [crypto.randomUUID(), crypto.randomUUID()],
  ownerless: crypto.randomUUID(),
};

const session = async (
  id: string,
  user: number,
  account: number,
  parent: string | null,
): Promise<void> => {
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "parentSessionId", "createdAt", "updatedAt")
     VALUES ('${id}', ${account}, ${user}, ${parent === null ? 'NULL' : `'${parent}'`}, now(), now())`,
  );
};

const parentOf = async (id: string): Promise<string | null> =>
  (await rows(`SELECT "parentSessionId" FROM "sessions" WHERE "id" = '${id}'`))[0]
    .parentSessionId as string | null;

const sessionCount = async (): Promise<number> =>
  Number((await rows(`SELECT count(*) AS n FROM "sessions"`))[0].n);

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  for (const i of [0, 1] as const) {
    fixture.users[i] = await insert(
      `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
       VALUES ('p${i}@test.local', 'x', 'p${i}', now(), now())`,
    );
    fixture.accounts[i] = await insert(
      `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
       VALUES (${fixture.users[i]}, 't', now(), now(), now())`,
    );
    await rows(
      `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
       VALUES ('${fixture.roots[i]}', ${fixture.accounts[i]}, ${fixture.users[i]}, now(), now())`,
    );
  }
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "createdAt", "updatedAt")
     VALUES ('${fixture.ownerless}', ${fixture.accounts[0]}, now(), now())`,
  );
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 23 on a database with sessions', () => {
  // Bug caught: existing sessions given a parent, a child accepted under another user's session or
  // under a session with no owner (an agent could then address a session across users), or a
  // deleted parent taking its children's history with it (or blocking the delete).
  test("keeps old rows parentless, takes only the same user's parent, and outlives it", async () => {
    expect(await parentOf(fixture.roots[0] ?? '')).toBeNull();
    const [u0 = 0, u1 = 0] = fixture.users;
    const [a0 = 0] = fixture.accounts;
    const [root0 = '', root1 = ''] = fixture.roots;
    const child = crypto.randomUUID();
    await session(child, u0, a0, root0);
    expect(await parentOf(child)).toBe(root0);
    await expect(session(crypto.randomUUID(), u0, a0, root1)).rejects.toThrow();
    await expect(session(crypto.randomUUID(), u0, a0, fixture.ownerless)).rejects.toThrow();
    await expect(session(crypto.randomUUID(), u1, a0, root0)).rejects.toThrow();

    await rows(`DELETE FROM "sessions" WHERE "id" = '${root0}'`);
    expect(await parentOf(child)).toBeNull();
  });

  // Bug caught: a down migration that fails or loses a session, and an up that cannot be applied
  // again after it.
  test('rolls back without losing a session, and applies again', async () => {
    const sessions = await sessionCount();
    await run(TARGET, 'down');
    expect(await sessionCount()).toBe(sessions);
    const columns = await rows(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'sessions' AND column_name = 'parentSessionId'`,
    );
    expect(columns).toEqual([]);
    await run(TARGET, 'up');
    const [u1 = 0] = fixture.users.slice(1);
    const [a1 = 0] = fixture.accounts.slice(1);
    const child = crypto.randomUUID();
    await session(child, u1, a1, fixture.roots[1] ?? '');
    expect(await parentOf(child)).toBe(fixture.roots[1] ?? '');
  });
});
