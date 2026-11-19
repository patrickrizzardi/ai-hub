import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The card a dispatched session was sent for (sessions.sentForTaskId): dispatch_agent's `taskId`
 * for a new agent, which the dispatcher could itself see. The board shows that session exactly that
 * one card (board/visibility.ts), because a worker is a different agent from the card's assignee and
 * so saw nothing of it.
 *
 * Nullable: every session from before this migration, and every session started with no card, has
 * none. The key carries userId, targeting tasks_id_userId_key (migration 52), so the database
 * refuses a card of another user. ON DELETE SET NULL on the card column only: deleting a card keeps
 * the session and its transcript. The column is never filled from text.
 *
 * The down drops the column, its constraint and its index; no other data changes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "sentForTaskId" BIGINT`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_sentForTask_fkey"
     FOREIGN KEY ("sentForTaskId", "userId") REFERENCES "tasks" ("id", "userId")
     ON DELETE SET NULL ("sentForTaskId") ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the SET NULL on a card's delete.
  await sequelize.query(`CREATE INDEX "sessions_sentForTaskId" ON "sessions" ("sentForTaskId")`, {
    transaction,
  });
};

// Dropping the column drops its constraint and index with it.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "sentForTaskId"`, { transaction });
};
