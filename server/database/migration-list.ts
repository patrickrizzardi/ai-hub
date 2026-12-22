import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * The migration files and their order, with no database behind them: this module imports neither
 * the models nor Sequelize, so code that must not connect yet (the test harness, before it has named
 * its scratch database) can read the chain. migration-utils.ts re-exports both.
 */

export const MIGRATIONS_DIR = join(import.meta.dir, 'migrations');

/*
 * Migrations whose file was renamed after a database had already applied it: the name that database
 * recorded in sequelizeMeta, mapped to the file's current name. The runners and the rehearsal read
 * the record through this map (migration-utils.ts adoptRenamedMigrations rewrites it), so a renamed
 * migration is not run a second time and is not reported as a file the checkout lacks.
 * 133-backup-settings clashed with 133-auto-name-sessions, which has the older claim to 133.
 * 153-session-owner-reply clashed with 153-proof-media, which has the older claim to 153.
 * 165-drop-session-owner-reply clashed with 165-verify-fail-limit, which has the older claim to 165.
 * 183-browser-drive-kind clashed with 183-artifact-guest-marks, which has the older claim to 183.
 */
export const RENAMED_MIGRATIONS: Readonly<Record<string, string>> = {
  '133-backup-settings': '137-backup-settings',
  '153-session-owner-reply': '157-session-owner-reply',
  '165-drop-session-owner-reply': '166-drop-session-owner-reply',
  '183-browser-drive-kind': '184-browser-drive-kind',
};

export const currentMigrationName = (recordedName: string): string =>
  RENAMED_MIGRATIONS[recordedName] ?? recordedName;

const prefixOf = (name: string): number => Number.parseInt(name, 10);

// Migration names are the file names without ".ts", ordered by their numeric prefix.
export const listMigrations = async (): Promise<Array<string>> => {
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
