import { sequelize } from './models';
import SequelizeMeta from './models/SequelizeMeta';
import {
  appliedMigrations,
  listMigrations,
  loadMigration,
  withMigrationLock,
} from './migration-utils';

// Applies every migration not yet recorded, in order; with `through`, stops once that one is
// applied (the migration rehearsal applies one at a time and compares the copy between them).
export const migrate = async (
  options: { through?: string; directory?: string } = {},
): Promise<void> =>
  withMigrationLock(async () => {
    const applied = await appliedMigrations();
    const { through, directory } = options;
    const names = await listMigrations(directory);
    if (through !== undefined && !names.includes(through)) {
      throw new Error(`No migration named "${through}"`);
    }
    for (const name of names.slice(
      0,
      through === undefined ? undefined : names.indexOf(through) + 1,
    )) {
      if (applied.has(name)) continue;
      console.log(`Running migration ${name}`);
      const migration = await loadMigration(name, directory);
      // A throw rolls back the migration and its record together, and stops the run.
      await sequelize.transaction(async (transaction) => {
        await migration.up(transaction);
        await SequelizeMeta.create({ table: name }, { transaction });
      });
    }
  });

if (import.meta.main) {
  await migrate();
  await sequelize.close();
}
