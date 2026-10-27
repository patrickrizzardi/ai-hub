import { sequelize } from './models';
import SequelizeMeta from './models/SequelizeMeta';
import {
  appliedMigrations,
  listMigrations,
  loadMigration,
  withMigrationLock,
} from './migration-utils';

export const migrate = (): Promise<void> =>
  withMigrationLock(async () => {
    const applied = await appliedMigrations();
    for (const name of await listMigrations()) {
      if (applied.has(name)) continue;
      console.log(`Running migration ${name}`);
      await (await loadMigration(name)).up();
      // Recorded only after the migration succeeds; a throw stops the run with this one unrecorded.
      await SequelizeMeta.create({ table: name });
    }
  });

if (import.meta.main) {
  await migrate();
  await sequelize.close();
}
