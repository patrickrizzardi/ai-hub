import pg from '../../node_modules/pg/lib/index.js';
const [operation, databaseName] = process.argv.slice(2);
const client = new pg.Client({
  host: process.env.POSTGRES_HOST,
  port: Number(process.env.POSTGRES_PORT),
  user: process.env.DB_ADMIN_USER,
  password: process.env.DB_ADMIN_PASSWORD,
  database: 'postgres',
});
try {
  await client.connect();
  if (operation === 'create') await client.query(`CREATE DATABASE ${databaseName}`);
  if (operation === 'drop') await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  const found = await client.query('select 1 from pg_database where datname=$1', [databaseName]);
  console.log(operation, databaseName, 'exists=', found.rowCount);
} catch (error) {
  console.log('ERR', (error as Error).message);
} finally {
  await client.end();
}
