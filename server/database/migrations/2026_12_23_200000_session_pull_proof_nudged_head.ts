import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessionPulls" ADD COLUMN "proofNudgedHeadSha" TEXT`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessionPulls" DROP COLUMN "proofNudgedHeadSha"`, {
    transaction,
  });
};
