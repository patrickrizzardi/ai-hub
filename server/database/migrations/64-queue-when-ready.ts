import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * tasks.queueWhenReady: a card a committed plan made with dependencies (server/modules/planning/),
 * waiting in the backlog for them. When the last of its dependencies reaches the dependency gate,
 * the hub moves it to queued (board/write.ts applySideEffects), so the plan's cards start in the
 * order their dependencies set without anyone queueing each by hand. Any status change clears it:
 * a card someone moved has been decided about, and the hub leaves it alone from then on.
 *
 * What the database refuses on its own: the flag on a card that is not in the backlog.
 *
 * Adds a column with a default and a check every existing row passes; the down drops both.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD COLUMN "queueWhenReady" BOOLEAN NOT NULL DEFAULT false`,
  );
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD CONSTRAINT "tasks_queueWhenReady_backlog" CHECK (
       NOT "queueWhenReady" OR "status" = 'backlog')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_queueWhenReady_backlog"`);
  await run(transaction, `ALTER TABLE "tasks" DROP COLUMN "queueWhenReady"`);
};
