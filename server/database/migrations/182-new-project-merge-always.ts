import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const defaultOf = (merge: string): string =>
  `jsonb_build_object('push', false, 'prCreate', false, 'issueCreate', false, 'merge', '${merge}'::text, 'worktreeRemove', true, 'workflowDispatch', true)`;

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "projects" ALTER COLUMN "gitApprovals" SET DEFAULT ${defaultOf('always')}`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `SET LOCAL lock_timeout = '10s'`);
  await run(
    transaction,
    `ALTER TABLE "projects" ALTER COLUMN "gitApprovals" SET DEFAULT ${defaultOf('gated')}`,
  );
};
