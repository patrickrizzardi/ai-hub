import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "browserDrives" ADD COLUMN "kind" TEXT`);
  await run(
    transaction,
    `UPDATE "browserDrives"
        SET "kind" = CASE WHEN "endReason" = 'scriptFinished' THEN 'script' ELSE 'manual' END`,
  );
  await run(
    transaction,
    `ALTER TABLE "browserDrives"
       ALTER COLUMN "kind" SET NOT NULL,
       ADD CONSTRAINT "browserDrives_kind_check" CHECK ("kind" IN ('script', 'manual'))`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "browserDrives" DROP COLUMN "kind"`);
};
