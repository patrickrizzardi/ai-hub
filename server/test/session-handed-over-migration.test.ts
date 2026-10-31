import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 44 (sessions.handedOver) on a database at 43 that already holds a session and one it
 * dispatched, read through the session view's own code, then rolled back and applied again. High
 * tier (migration): the case names the bugs it catches. Run with the compose stack up: see
 * harness.ts.
 */

const TARGET = '44-session-handed-over';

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

const [parent, child, handed] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
let owner: number;
let accountId: number;

// A session row as every insert wrote it before this migration, naming no hand-over.
const insertSession = async (id: string, parentSessionId: string | null): Promise<void> => {
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "parentSessionId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, now(), now())`,
    [id, accountId, owner, parentSessionId],
  );
};

const handedColumn = async (): Promise<Array<unknown>> =>
  rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'handedOver'`,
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
  await insertSession(parent, null);
  await insertSession(child, parent);
  await run(TARGET, 'up');
  // and every later one, so the models the view code reads through match the schema
  const names = await migrations.listMigrations();
  for (const name of names.slice(names.indexOf(TARGET) + 1)) await run(name, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 44', () => {
  // High tier. Bug caught: a column that is nullable or has no default, so a session from before
  // it, or one written by an insert that names no hand-over, fails to read; a dispatched session
  // read as handed to its dispatcher; a stored hand-over the view does not show; the raw flag in
  // the view; a rollback that leaves the column or loses a session; or an up that cannot run after
  // its down.
  test('reads every session as not handed over, shows a hand-over, and rolls back cleanly', async () => {
    expect(await handedColumn()).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
    await insertSession(handed, parent);
    await rows(`UPDATE "sessions" SET "handedOver" = true WHERE "id" = $1`, [handed]);
    const handedTo = async (): Promise<Array<unknown>> =>
      Promise.all(
        [parent, child, handed].map(async (id) => {
          const view = await sessions.findSession(owner, id);
          return [view.handedTo, 'handedOver' in view];
        }),
      );
    expect(await handedTo()).toEqual([
      [null, false],
      [null, false],
      [parent, false],
    ]);

    await run(TARGET, 'down');
    expect(await handedColumn()).toEqual([]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "sessions"`)).toEqual([{ n: 3 }]);
    await run(TARGET, 'up');
    expect(await handedTo()).toEqual([
      [null, false],
      [null, false],
      [null, false],
    ]);
  });
});
