import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sequelize } from './models';
import SequelizeMeta from './models/SequelizeMeta';

const MIGRATIONS_DIR = join(import.meta.dir, 'migrations');
const META_TABLE = 'sequelizeMeta';
const LOCK_KEY = 727_274; // arbitrary constant, shared by every process that migrates this database

export type Migration = {
  up: () => Promise<void>;
  down: () => Promise<void>;
};

const prefixOf = (name: string): number => Number.parseInt(name, 10);

// Migration names are the file names without ".ts", ordered by their numeric prefix.
export const listMigrations = async (): Promise<string[]> => {
  const names = (await readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => file.slice(0, -'.ts'.length));

  const seen = new Map<number, string>();
  for (const name of names) {
    const prefix = prefixOf(name);
    if (Number.isNaN(prefix)) throw new Error(`Migration "${name}" must start with a number`);
    const other = seen.get(prefix);
    if (other) throw new Error(`Migrations "${other}" and "${name}" share the prefix ${prefix}`);
    seen.set(prefix, name);
  }

  return names.sort((a, b) => prefixOf(a) - prefixOf(b));
};

export const metaTableExists = (): Promise<boolean> =>
  sequelize.getQueryInterface().tableExists(META_TABLE);

export const appliedMigrations = async (): Promise<Set<string>> => {
  // Migration 0 creates the meta table, so on a fresh database nothing can be applied yet.
  if (!(await metaTableExists())) return new Set();
  const rows = await SequelizeMeta.findAll();
  return new Set(rows.map((row) => row.table));
};

export const loadMigration = async (name: string): Promise<Migration> => {
  const migration = await import(join(MIGRATIONS_DIR, `${name}.ts`));
  if (typeof migration.up !== 'function' || typeof migration.down !== 'function') {
    throw new TypeError(`Migration "${name}" must export both up and down`);
  }
  return migration;
};

// The advisory lock lives on this transaction's connection only. Migrations run on other pool
// connections, so they are not inside the transaction, but a second process waits here.
export const withMigrationLock = <T>(work: () => Promise<T>): Promise<T> =>
  sequelize.transaction(async (lockTransaction) => {
    await sequelize.query('SELECT pg_advisory_xact_lock(:key)', {
      replacements: { key: LOCK_KEY },
      transaction: lockTransaction,
    });
    return work();
  });
