import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "taskVerifications"
       ADD COLUMN "leadSessionId" UUID REFERENCES "sessions" ("id") ON DELETE SET NULL,
       ADD COLUMN "launchText" TEXT`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "taskVerifications" DROP COLUMN "launchText", DROP COLUMN "leadSessionId"`,
    { transaction },
  );
};
