/*
 * Migrates the empty database named by the first argument with the real migrations, then exits.
 * Run as a child process by ensureTemplate (template-database.ts) so the models' connection, which
 * is made once at import, never lives in a test process and is closed before the template is
 * renamed into place.
 */
export {};

const [, , database] = Bun.argv;
if (database === undefined) throw new Error('Usage: bun build-template.ts <database>');

Bun.env['POSTGRES_DB'] = database;
Bun.env['DB_POOL_MAX'] = '2';
Bun.env['DB_POOL_MIN'] = '0';

const { sequelize } = await import('../database/models');
const { migrate } = await import('../database/migrate');
await migrate();
await sequelize.close();
