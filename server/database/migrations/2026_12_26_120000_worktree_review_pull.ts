import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "worktrees"
       ADD COLUMN "reviewPull" INTEGER,
       ADD CONSTRAINT "worktrees_review_pull_check" CHECK ("reviewPull" IS NULL OR "reviewPull" > 0)`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "worktrees"
       DROP CONSTRAINT "worktrees_review_pull_check",
       DROP COLUMN "reviewPull"`,
  );
};
