import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "serviceInstances" ADD COLUMN "wipePending" BOOLEAN NOT NULL DEFAULT false`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "serviceInstances" DROP COLUMN "wipePending"`, {
    transaction,
  });
};
