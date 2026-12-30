import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const swapBlockedByValue = async (
  transaction: Transaction,
  from: string,
  to: string,
): Promise<void> => {
  await run(transaction, `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_blockedBy_check"`);
  await run(transaction, `ALTER TABLE "taskEvents" DROP CONSTRAINT "taskEvents_blockedBy_check"`);
  await run(transaction, `UPDATE "tasks" SET "blockedBy" = '${to}' WHERE "blockedBy" = '${from}'`);
  await run(
    transaction,
    `UPDATE "taskEvents" SET "blockedBy" = '${to}' WHERE "blockedBy" = '${from}'`,
  );
  await run(
    transaction,
    `ALTER TABLE "tasks"
       ADD CONSTRAINT "tasks_blockedBy_check" CHECK ("blockedBy" IN ('lead', '${to}'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "taskEvents"
       ADD CONSTRAINT "taskEvents_blockedBy_check"
         CHECK ("blockedBy" IS NULL OR ("blockedBy" IN ('lead', '${to}') AND "toStatus" = 'blocked'))`,
  );
};

export const up = async (transaction: Transaction): Promise<void> => {
  await swapBlockedByValue(transaction, 'patrick', 'owner');
};

export const down = async (transaction: Transaction): Promise<void> => {
  await swapBlockedByValue(transaction, 'owner', 'patrick');
};
