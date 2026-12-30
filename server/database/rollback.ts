// First, so a migration rehearsal that loads this module stops before the models connect.
import './rollback-guard';
import { sequelize } from './models';
import SequelizeMeta from './models/SequelizeMeta';
import {
  appliedMigrations,
  appliedMigrationsOldestFirst,
  listMigrations,
  loadMigration,
  metaTableExists,
  withMigrationLock,
} from './migration-utils';
import { refuseDuringRehearsal } from './rehearsal-guards';

// Undoes the most recently applied migration, or every applied migration most recent first with all: true.
export const rollback = async (options: { all: boolean }): Promise<void> => {
  refuseDuringRehearsal('roll a migration back');
  return withMigrationLock(async () => {
    const applied = await appliedMigrations();
    const names = await listMigrations();

    const missing = [...applied].filter((name) => !names.includes(name));
    if (missing.length > 0) {
      throw new Error(`Applied migrations have no file to roll back: ${missing.join(', ')}`);
    }

    const recordedOrder = await appliedMigrationsOldestFirst();
    const oldestFirst = recordedOrder ?? names.filter((name) => applied.has(name));
    const newestFirst = oldestFirst.toReversed();
    const toRevert = options.all ? newestFirst : newestFirst.slice(0, 1);
    if (toRevert.length === 0) console.log('Nothing to roll back');

    for (const name of toRevert) {
      console.log(`Rolling back migration ${name}`);
      const migration = await loadMigration(name);
      await sequelize.transaction(async (transaction) => {
        await migration.down(transaction);
        // Rolling back migration 0 drops the meta table itself, so there is no row left to remove.
        if (await metaTableExists(transaction)) {
          await SequelizeMeta.destroy({ where: { table: name }, transaction });
        }
      });
    }
  });
};

if (import.meta.main) {
  const all = Bun.argv.includes('--all');
  // Asked before the lock is taken so a person deciding never blocks another migrator.
  // With no terminal attached the answer is null, so unattended runs abort instead of dropping tables.
  const confirmed =
    !all ||
    // oxlint-disable-next-line no-alert -- a typed confirmation is the guard on dropping every table
    prompt('This rolls back EVERY migration and drops their tables. Type "yes" to continue:')
      ?.trim()
      .toLowerCase() === 'yes';

  if (confirmed) await rollback({ all });
  else console.log('Aborted');
  await sequelize.close();
}
