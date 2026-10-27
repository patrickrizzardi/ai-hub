import { sequelize } from './models';
import SequelizeMeta from './models/SequelizeMeta';
import {
  appliedMigrations,
  listMigrations,
  loadMigration,
  withMigrationLock,
} from './migration-utils';

export const migrate = async (): Promise<void> =>
  withMigrationLock(async () => {
    const applied = await appliedMigrations();
    for (const name of await listMigrations()) {
      if (applied.has(name)) continue;
      console.log(`Running migration ${name}`);
      const migration = await loadMigration(name);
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
