import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sequelizeMeta" ADD COLUMN "appliedOrder" bigserial`, {
    transaction,
  });
  await sequelize.query(
    `UPDATE "sequelizeMeta" SET "appliedOrder" = ranked."position"
       FROM (
         SELECT "table",
                row_number() OVER (
                  ORDER BY ("table" !~ '^[0-9]+-'),
                           substring("table" FROM '^([0-9]+)-')::bigint,
                           "table"
                ) AS "position"
           FROM "sequelizeMeta"
       ) AS ranked
      WHERE "sequelizeMeta"."table" = ranked."table"`,
    { transaction },
  );
  await sequelize.query(
    `SELECT setval(
       pg_get_serial_sequence('"sequelizeMeta"', 'appliedOrder'),
       coalesce((SELECT max("appliedOrder") FROM "sequelizeMeta"), 0) + 1,
       false
     )`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sequelizeMeta" DROP COLUMN "appliedOrder"`, { transaction });
};
