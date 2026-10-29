import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 33 (sessionRequests, and the cacheMissTokens setting), applied to a database at 32
 * that holds a session, then rolled back and applied again. High tier (migration): the case names
 * the bug it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '33-session-requests';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string, bind: Array<unknown> = []): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql, { bind });
  return result;
};

const fails = async (sql: string, bind: Array<unknown> = []): Promise<boolean> =>
  db.sequelize.query(sql, { bind }).then(
    () => false,
    () => true,
  );

const sessionId = crypto.randomUUID();
const runId = crypto.randomUUID();

const request = (index: number, missExpected: string | null = null): Promise<boolean> =>
  fails(
    `INSERT INTO "sessionRequests" ("sessionId", "runId", "requestIndex", "model", "inputTokens",
       "outputTokens", "cacheReadTokens", "cacheCreationTokens", "missExpected")
     VALUES ($1, $2, $3, 'claude-sonnet-5-5', 3, 40, 4029, 127, $4)`,
    [sessionId, runId, index, missExpected],
  );

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('r@test.local', 'x', 'r', now(), now()) RETURNING "id"`,
  );
  const [account] = await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES ($1, 't', now(), now(), now()) RETURNING "id"`,
    [user.id],
  );
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [sessionId, account.id, user.id],
  );
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 33', () => {
  // High tier. Bug caught: a request recorded twice under one run and index, a verdict outside the
  // known reasons, rows outliving their session, a setting stored before the owner set one, a
  // rollback that leaves the table or the column behind, or an up that cannot run after its down.
  test('records requests once per run and index, cascades, and rolls back cleanly', async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      await run(TARGET, 'up');
      expect(await rows(`SELECT "cacheMissTokens" FROM "hubSettings"`)).toEqual([
        { cacheMissTokens: null },
      ]);
      expect(await request(0, 'firstRequest')).toBe(false);
      expect(await request(1)).toBe(false);
      expect(await request(1)).toBe(true);
      expect(await request(2, 'somethingElse')).toBe(true);
      expect(await rows(`SELECT "missAlarm", "missTokens" FROM "sessionRequests"`)).toEqual([
        { missAlarm: false, missTokens: null },
        { missAlarm: false, missTokens: null },
      ]);
      await run(TARGET, 'down');
      expect(await rows(`SELECT to_regclass('"sessionRequests"') AS t`)).toEqual([{ t: null }]);
      expect(
        await rows(`SELECT column_name FROM information_schema.columns
                    WHERE table_name = 'hubSettings' AND column_name = 'cacheMissTokens'`),
      ).toEqual([]);
    }
    await run(TARGET, 'up');
    expect(await request(0)).toBe(false);
    await rows(`DELETE FROM "sessions" WHERE "id" = $1`, [sessionId]);
    expect(await rows(`SELECT count(*)::int AS n FROM "sessionRequests"`)).toEqual([{ n: 0 }]);
  });
});
