import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 24 (hubSettings, the hub's one settings row), applied to a database at 23, then rolled
 * back and applied again. High tier (migration): the case names the bug it catches. Run with the
 * compose stack up: see harness.ts.
 */

const TARGET = '24-hub-settings';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

const fails = async (sql: string): Promise<boolean> =>
  db.sequelize.query(sql).then(
    () => false,
    () => true,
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

describe('migration 24', () => {
  // High tier. Bug caught: no row to read (every read of the settings fails), a second row that
  // makes "the" settings ambiguous, a value stored before the owner set one, a rollback that leaves
  // the table behind, or an up that cannot run again after its down.
  test('creates the one row, keeps it the only one, and rolls back cleanly', async () => {
    // twice: the second up runs after the first down
    for (let pass = 0; pass < 2; pass += 1) {
      await run(TARGET, 'up');
      const [row] = await rows('SELECT * FROM "hubSettings"');
      expect(row).toMatchObject({
        id: 1,
        maxRunningSessions: null,
        waitTimeoutSeconds: null,
        runNudgeSeconds: null,
        contextNudgeTokens: null,
        stallSeconds: null,
      });
      expect(await rows('SELECT count(*)::int AS n FROM "hubSettings"')).toEqual([{ n: 1 }]);
      expect(await fails('INSERT INTO "hubSettings" ("id") VALUES (2)')).toBe(true);
      expect(await fails('INSERT INTO "hubSettings" DEFAULT VALUES')).toBe(true);
      await run(TARGET, 'down');
      expect(await rows(`SELECT to_regclass('"hubSettings"') AS t`)).toEqual([{ t: null }]);
    }
  });
});
