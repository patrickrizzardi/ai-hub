import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 47 (accounts.planLimits) on a database at 46 that already holds an account, then rolled
 * back and applied again. High tier (migration). Run with the compose stack up: see harness.ts.
 */

const TARGET = '47-account-plan-limits';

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

const column = async (): Promise<Array<unknown>> =>
  rows(
    `SELECT "is_nullable", "data_type" FROM "information_schema"."columns"
     WHERE "table_name" = 'accounts' AND "column_name" = 'planLimits'`,
  );

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

// Bug caught: the column added NOT NULL (an existing account cannot be read, or the add fails on a
// table with rows), not jsonb (the report cannot be stored as written), an account lost by the
// down migration, or an up that cannot run again after a down.
test('adds a nullable jsonb planLimits that existing accounts read as null, and rolls back', async () => {
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('owner@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES ($1, '', now(), now(), now())`,
    [user.id],
  );

  await run(TARGET, 'up');
  expect(await column()).toEqual([{ is_nullable: 'YES', data_type: 'jsonb' }]);
  expect(await rows(`SELECT "planLimits" FROM "accounts"`)).toEqual([{ planLimits: null }]);
  await rows(`UPDATE "accounts" SET "planLimits" = $1`, [
    JSON.stringify({ fiveHour: null, sevenDay: { percent: 34, resetsAt: null }, measuredAt: 'x' }),
  ]);

  await run(TARGET, 'down');
  expect(await column()).toEqual([]);
  expect(await rows(`SELECT count(*)::int AS "n" FROM "accounts"`)).toEqual([{ n: 1 }]);

  await run(TARGET, 'up');
  expect(await column()).toHaveLength(1);
});
