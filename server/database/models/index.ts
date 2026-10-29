import pg from 'pg';
import { Sequelize } from 'sequelize';

// The pg driver returns BIGINT (int8, oid 20) as a string, and Sequelize's postgres dialect adds
// no parser for it. Every id is BIGINT and the shared types say number, and SUM() over INTEGER
// columns also yields int8. Ids and token sums stay far below 2^53.
pg.types.setTypeParser(20, (value: string) => Number.parseInt(value, 10));
// BIGINT[] (int8[], oid 1016), a list of ids, the same way. pg-types' TypeId names scalar types
// only, so the array's oid goes through functions typed for any oid.
const INT8_ARRAY = 1016;
const getParser = pg.types.getTypeParser as (oid: number) => (value: string) => unknown;
const setParser = pg.types.setTypeParser as (
  oid: number,
  parse: (value: string) => unknown,
) => void;
const parseTextArray = getParser(INT8_ARRAY);
setParser(INT8_ARRAY, (value) =>
  (parseTextArray(value) as Array<string | null>).map((item) =>
    item === null ? null : Number.parseInt(item, 10),
  ),
);

// No fallback: a default password in code would be the first one tried against a database that
// has none. compose.yml passes it in from the root .env.
const postgresPassword = Bun.env['POSTGRES_PASSWORD'];
if (postgresPassword === undefined || postgresPassword === '') {
  throw new Error('POSTGRES_PASSWORD is not set');
}

const initializeSequelize = (): Sequelize => {
  const sequelize = new Sequelize({
    dialect: 'postgres',
    host: Bun.env['POSTGRES_HOST'] ?? 'postgres',
    port: Number(Bun.env['POSTGRES_PORT'] ?? 5432),
    username: Bun.env['POSTGRES_USER'] ?? 'admin',
    password: postgresPassword,
    database: Bun.env['POSTGRES_DB'] ?? 'hub',
    logging: false,

    pool: {
      max: 100,
      min: 5,
      acquire: 10000,
      idle: 60000,
    },

    dialectOptions: {
      connectTimeout: 10000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 240_000,
    },
  });

  sequelize
    .authenticate()
    .then(() => {
      console.log('Connection to the database has been established successfully');
    })
    .catch((err) => {
      console.error(`Unable to connect to the database`, err);
    });

  return sequelize;
};

export const sequelize = await initializeSequelize();
