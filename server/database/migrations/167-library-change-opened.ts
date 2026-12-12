import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "libraryChanges" ADD COLUMN "openedAt" TIMESTAMP WITH TIME ZONE`,
    {
      transaction,
    },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "libraryChanges" DROP COLUMN "openedAt"`, { transaction });
};
