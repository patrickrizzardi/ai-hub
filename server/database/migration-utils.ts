import { join } from 'node:path';
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { MIGRATIONS_DIR, RENAMED_MIGRATIONS } from './migration-list';
import { sequelize } from './models';
import SequelizeMeta from './models/SequelizeMeta';

export { listMigrations } from './migration-list';

const META_TABLE = 'sequelizeMeta';
const LOCK_KEY = 727_274; // arbitrary constant, shared by every process that migrates this database

// Each migration runs inside its own transaction together with its sequelizeMeta write, so a
// failure rolls back every statement it made and the migration stays unrecorded. Postgres DDL is
// transactional; pass the transaction to every query.
export interface Migration {
  up: (transaction: Transaction) => Promise<void>;
  down: (transaction: Transaction) => Promise<void>;
}

export const metaTableExists = async (transaction?: Transaction): Promise<boolean> =>
  sequelize.getQueryInterface().tableExists(META_TABLE, transaction ? { transaction } : {});

// Rewrites a recorded name from before a rename to the file's current name (RENAMED_MIGRATIONS),
// keeping the row: the migration's table is already there, so it must not run again. A record
// holding both names is left as it is; the runners then stop on the one with no file.
const adoptRenamedMigrations = async (): Promise<void> => {
  for (const [oldName, newName] of Object.entries(RENAMED_MIGRATIONS)) {
    await sequelize.query(
      `UPDATE "sequelizeMeta" SET "table" = :newName
        WHERE "table" = :oldName
          AND NOT EXISTS (SELECT 1 FROM "sequelizeMeta" WHERE "table" = :newName)`,
      { replacements: { oldName, newName } },
    );
  }
};

// Callers hold the migration lock (withMigrationLock): this writes when the record has a renamed
// migration under its old name.
export const appliedMigrations = async (): Promise<Set<string>> => {
  // Migration 0 creates the meta table, so on a fresh database nothing can be applied yet.
  if (!(await metaTableExists())) return new Set();
  await adoptRenamedMigrations();
  const rows = await SequelizeMeta.findAll();
  return new Set(rows.map((row) => row.table));
};

export const appliedMigrationsOldestFirst = async (): Promise<Array<string> | null> => {
  if (!(await metaTableExists())) return null;
  const columns = await sequelize.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM "information_schema"."columns"
        WHERE "table_schema" = current_schema()
          AND "table_name" = :metaTable AND "column_name" = 'appliedOrder'
     ) AS "found"`,
    { replacements: { metaTable: META_TABLE }, type: QueryTypes.SELECT },
  );
  if (!columns[0]?.found) return null;
  const rows = await sequelize.query<{ table: string }>(
    `SELECT "table" FROM "sequelizeMeta" ORDER BY "appliedOrder"`,
    { type: QueryTypes.SELECT },
  );
  return rows.map((row) => row.table);
};

export const loadMigration = async (
  name: string,
  directory: string = MIGRATIONS_DIR,
): Promise<Migration> => {
  const migration: unknown = await import(join(directory, `${name}.ts`));
  const { up, down } = migration as Partial<Record<keyof Migration, unknown>>;
  if (typeof up !== 'function' || typeof down !== 'function') {
    throw new TypeError(`Migration "${name}" must export both up and down`);
  }
  return { up, down } as Migration;
};

// The advisory lock lives on this transaction's connection only. Migrations run on other pool
// connections, so they are not inside the transaction, but a second process waits here.
export const withMigrationLock = async <T>(work: () => Promise<T>): Promise<T> =>
  sequelize.transaction(async (lockTransaction) => {
    await sequelize.query('SELECT pg_advisory_xact_lock(:key)', {
      replacements: { key: LOCK_KEY },
      transaction: lockTransaction,
    });
    return work();
  });
