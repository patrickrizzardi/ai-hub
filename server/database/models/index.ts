import { Sequelize } from 'sequelize';

const initializeSequelize = async (): Promise<Sequelize> => {
  const sequelize = new Sequelize({
    dialect: 'postgres',
    host: Bun.env['DATABASE_HOST'] ?? 'postgres',
    port: Number(Bun.env['DATABASE_PORT']) ?? 5432,
    username: Bun.env['DATABASE_USER'] ?? 'admin',
    password: Bun.env['DATABASE_PASSWORD'] ?? 'password',
    database: Bun.env['DATABASE_NAME'] ?? 'hub',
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
