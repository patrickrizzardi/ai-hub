import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "serviceAttachments" ADD COLUMN "provisioned" BOOLEAN NOT NULL DEFAULT false`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "serviceAttachments" DROP COLUMN "provisioned"`, {
    transaction,
  });
};
