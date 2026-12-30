import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "users"
       ADD COLUMN "allPausedKind" TEXT,
       ADD CONSTRAINT "users_allPausedKind_check"
         CHECK ("allPausedKind" IN ('pause', 'stop')),
       ADD CONSTRAINT "users_allPausedKind_needs_hold"
         CHECK ("allPausedKind" IS NULL OR "allPausedAt" IS NOT NULL)`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "users"
       DROP CONSTRAINT "users_allPausedKind_needs_hold",
       DROP CONSTRAINT "users_allPausedKind_check",
       DROP COLUMN "allPausedKind"`,
    { transaction },
  );
};
