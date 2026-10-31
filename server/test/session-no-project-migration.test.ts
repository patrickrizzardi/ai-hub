import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 45 (sessions.noProject) on a database at 44 that already holds a session whose project
 * was deleted (projectId null), read through the session view's own code, then rolled back and
 * applied again. High tier (migration): the case names the bugs it catches. Run with the compose
 * stack up: see harness.ts.
 */

const TARGET = '45-session-no-project';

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

const [orphan, scratch] = [crypto.randomUUID(), crypto.randomUUID()];
let owner: number;
let accountId: number;

// A session row as every insert wrote it before this migration: no project named, no flag.
const insertSession = async (id: string): Promise<void> => {
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [id, accountId, owner],
  );
};

const noProjectColumn = async (): Promise<Array<unknown>> =>
  rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessions' AND "column_name" = 'noProject'`,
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
  await insertSession(orphan);
  await run(TARGET, 'up');
  // and every later one, so the models the view code reads through match the schema
  const names = await migrations.listMigrations();
  for (const name of names.slice(names.indexOf(TARGET) + 1)) await run(name, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 45', () => {
  // High tier (migration). Bug caught: a column that is nullable or has no default, so a session
  // from before it, or one written by an insert that names no flag, fails to read; a session whose
  // project was deleted before the migration read as a no-project one (which would then be resumed
  // in a scratch folder); a stored flag the view does not show; a rollback that leaves the column or
  // loses a session; or an up that cannot run after its down.
  test('reads every earlier session as in a project, shows the flag, and rolls back cleanly', async () => {
    expect(await noProjectColumn()).toEqual([{ is_nullable: 'NO', column_default: 'false' }]);
    await insertSession(scratch);
    await rows(`UPDATE "sessions" SET "noProject" = true WHERE "id" = $1`, [scratch]);
    const flags = async (): Promise<Array<unknown>> =>
      Promise.all(
        [orphan, scratch].map(async (id) => {
          const view = await sessions.findSession(owner, id);
          return [view.projectId, view.noProject];
        }),
      );
    expect(await flags()).toEqual([
      [null, false],
      [null, true],
    ]);

    await run(TARGET, 'down');
    expect(await noProjectColumn()).toEqual([]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "sessions"`)).toEqual([{ n: 2 }]);
    await run(TARGET, 'up');
    expect(await flags()).toEqual([
      [null, false],
      [null, false],
    ]);
  });
});
