import pg from 'pg';

/*
 * A connection to the Postgres server's maintenance database ("postgres", which every cluster has),
 * where CREATE and DROP DATABASE run. It reads the same POSTGRES_* variables the models do
 * (models/index.ts) and imports neither the models nor Sequelize, so code that has not yet decided
 * which database the models connect to (the test harness, the migration rehearsal) can use it.
 */

export interface ServerConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

export const serverConfig = (): ServerConfig => {
  const password = Bun.env['POSTGRES_PASSWORD'];
  if (password === undefined || password === '') throw new Error('POSTGRES_PASSWORD is not set');
  return {
    host: Bun.env['POSTGRES_HOST'] ?? 'postgres',
    port: Number(Bun.env['POSTGRES_PORT'] ?? 5432),
    user: Bun.env['POSTGRES_USER'] ?? 'admin',
    password,
  };
};

export const withAdmin = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ ...serverConfig(), database: 'postgres' });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

export const adminQuery = async (sql: string): Promise<void> =>
  withAdmin(async (client) => {
    await client.query(sql);
  });
