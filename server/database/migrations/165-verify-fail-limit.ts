import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "projects"
       ADD COLUMN "verifyFailLimit" INTEGER DEFAULT 3,
       ADD CONSTRAINT "projects_verifyFailLimit_check"
         CHECK ("verifyFailLimit" IS NULL OR "verifyFailLimit" >= 1)`,
    { transaction },
  );
  await sequelize.query(`ALTER TABLE "taskVerifications" ADD COLUMN "worktreeBranch" TEXT`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "taskVerifications" DROP COLUMN "worktreeBranch"`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "projects"
       DROP CONSTRAINT "projects_verifyFailLimit_check",
       DROP COLUMN "verifyFailLimit"`,
    { transaction },
  );
};
