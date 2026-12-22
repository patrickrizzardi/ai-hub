import { afterAll, beforeAll, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Migration renames (database/migration-list.ts RENAMED_MIGRATIONS, adopted by migration-utils.ts).
 * High tier (migrations, data integrity).
 */

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness();
});

afterAll(async () => {
  await harness.stop();
});

// Bug caught: a database that applied 133-backup-settings before it was renumbered reads as
// "137-backup-settings pending", so migrate runs it again and fails on the existing table, or a
// rollback stops on an applied migration with no file.
test('a migration recorded under its old name counts as applied under its new name', async () => {
  const { sequelize } = await import('../database/models');
  const { appliedMigrations } = await import('../database/migration-utils');
  await sequelize.query(
    `UPDATE "sequelizeMeta" SET "table" = '133-backup-settings' WHERE "table" = '137-backup-settings'`,
  );

  const applied = await appliedMigrations();

  expect(applied.has('137-backup-settings')).toBe(true);
  expect(applied.has('133-backup-settings')).toBe(false);
  const recorded = await sequelize.query<{ table: string }>(
    `SELECT "table" FROM "sequelizeMeta" WHERE "table" LIKE '%-backup-settings'`,
    { type: QueryTypes.SELECT },
  );
  expect(recorded).toEqual([{ table: '137-backup-settings' }]);
});

// Bug caught: two migrations both numbered 165 reached main. A database that applied
// 165-drop-session-owner-reply under that name must not run 166-drop-session-owner-reply again (the
// column is gone, so the second drop fails the migrate), and a database that applied
// 165-verify-fail-limit must keep it recorded once, neither skipped nor re-run.
test('migrating a database that applied either 165 migration runs and skips nothing', async () => {
  const { sequelize } = await import('../database/models');
  const { migrate } = await import('../database/migrate');
  await sequelize.query(
    `UPDATE "sequelizeMeta" SET "table" = '165-drop-session-owner-reply' WHERE "table" = '166-drop-session-owner-reply'`,
  );

  await migrate();

  const recorded = await sequelize.query<{ table: string }>(
    `SELECT "table" FROM "sequelizeMeta" WHERE "table" LIKE '165-%' OR "table" LIKE '166-%' ORDER BY "table"`,
    { type: QueryTypes.SELECT },
  );
  expect(recorded).toEqual([
    { table: '165-verify-fail-limit' },
    { table: '166-drop-session-owner-reply' },
  ]);
});

// Bug caught: two migrations both numbered 183 reached main, so the migration list threw and no
// database could migrate. A database that applied 183-browser-drive-kind under that name must not run
// 184-browser-drive-kind again (the kind column exists, so a second add fails the migrate), and the
// other 183 migration stays recorded once.
test('migrating a database that applied the old 183 browser drive migration runs and skips nothing', async () => {
  const { sequelize } = await import('../database/models');
  const { migrate } = await import('../database/migrate');
  await sequelize.query(
    `UPDATE "sequelizeMeta" SET "table" = '183-browser-drive-kind' WHERE "table" = '184-browser-drive-kind'`,
  );

  await migrate();

  const recorded = await sequelize.query<{ table: string }>(
    `SELECT "table" FROM "sequelizeMeta" WHERE "table" LIKE '183-%' OR "table" LIKE '184-%' ORDER BY "table"`,
    { type: QueryTypes.SELECT },
  );
  expect(recorded).toEqual([
    { table: '183-artifact-guest-marks' },
    { table: '184-browser-drive-kind' },
  ]);
});
