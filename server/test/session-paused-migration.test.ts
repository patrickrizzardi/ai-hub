import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 43 (sessions.paused) on a database at 42 that already holds sessions, read through the
 * session view's own code, then rolled back and applied again. High tier (migration): the case
 * names the bugs it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '43-session-paused';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');
let sessions: typeof import('../modules/sessions/sessions');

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

const [before, after] = [crypto.randomUUID(), crypto.randomUUID()];
let owner: number;
let accountId: number;

// A session row as every insert wrote it before this migration, naming no pause.
const insertSession = async (id: string): Promise<void> => {
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [id, accountId, owner],
  );
};

const pausedColumn = async (): Promise<Array<unknown>> =>
  rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'paused'`,
  );

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  sessions = await import('../modules/sessions/sessions');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('owner@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  owner = user.id as number;
  const [account] = await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES ($1, 't', now(), now(), now()) RETURNING "id"`,
    [owner],
  );
  accountId = account.id as number;
  await insertSession(before);
  await run(TARGET, 'up');
  // and every later one, so the models the view code reads through match the schema
  const names = await migrations.listMigrations();
  for (const name of names.slice(names.indexOf(TARGET) + 1)) await run(name, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 43', () => {
  // High tier. Bug caught: a column that is nullable or has no default, so a session from before it,
  // or one written by an insert that names no pause, reads as paused or fails to read; a stored
  // pause the view does not show; the raw flag in the view; a rollback that leaves the column or
  // loses a session; or an up that cannot run after its down.
  test('reads every session as not paused, holds a pause, and rolls back cleanly', async () => {
    expect(await pausedColumn()).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
    await insertSession(after);
    await rows(`UPDATE "sessions" SET "paused" = true WHERE "id" = $1`, [after]);
    const pauses = async (): Promise<Array<unknown>> =>
      Promise.all(
        [before, after].map(async (id) => {
          const view = await sessions.findSession(owner, id);
          return [view.pause, 'paused' in view];
        }),
      );
    expect(await pauses()).toEqual([
      ['none', false],
      ['paused', false],
    ]);

    await run(TARGET, 'down');
    expect(await pausedColumn()).toEqual([]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "sessions"`)).toEqual([{ n: 2 }]);
    await run(TARGET, 'up');
    expect(await pauses()).toEqual([
      ['none', false],
      ['none', false],
    ]);
  });
});
