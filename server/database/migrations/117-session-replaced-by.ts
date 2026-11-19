import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The session that took over from this one when it was handed off (sessions.replacedBySessionId,
 * server/modules/sessions/handOff.ts): the old session is retired and points at its successor, so a
 * wait or a message to the old id is answered "handed off to <new id>" instead of reaching a session
 * that no longer owns the work.
 *
 * Nullable: every session from before this migration, and every session nobody replaced, has none.
 * The key carries userId, targeting sessions_id_userId_key as the parent link does (migration 23),
 * so the database refuses a successor of another user. ON DELETE SET NULL on the successor column
 * only: deleting the successor keeps the old session and its transcript. The column is never filled
 * from text.
 *
 * The down drops the column, its constraint and its index; no other data changes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "replacedBySessionId" UUID`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_replacedBy_fkey"
     FOREIGN KEY ("replacedBySessionId", "userId") REFERENCES "sessions" ("id", "userId")
     ON DELETE SET NULL ("replacedBySessionId") ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the SET NULL on a successor's delete.
  await sequelize.query(
    `CREATE INDEX "sessions_replacedBySessionId" ON "sessions" ("replacedBySessionId")`,
    { transaction },
  );
};

// Dropping the column drops its constraint and index with it.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "replacedBySessionId"`, {
    transaction,
  });
};
