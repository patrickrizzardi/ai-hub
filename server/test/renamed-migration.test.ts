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
