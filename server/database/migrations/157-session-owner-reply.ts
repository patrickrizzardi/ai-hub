import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       ADD COLUMN "ownerReply" TEXT,
       ADD CONSTRAINT "sessions_ownerReply_check"
         CHECK ("ownerReply" IN ('waiting', 'done', 'unknown'))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions"
       DROP CONSTRAINT "sessions_ownerReply_check",
       DROP COLUMN "ownerReply"`,
    { transaction },
  );
};
