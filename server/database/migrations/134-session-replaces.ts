import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The session a replacement dispatch took over from (sessions.replacesSessionId, written by
 * server/modules/sessions/dispatch.ts for a dispatch_agent call with replacesSessionId): the new
 * session points back at the one it replaces, so the conversation a later hand-off carries
 * (handOffConversation.ts) reads the replaced session's conversation before the new session's own.
 * The replaced session itself is left as it was: not retired, no replacedBySessionId.
 *
 * Nullable: every session from before this migration, and every session that replaced none, has
 * none. The key carries userId, targeting sessions_id_userId_key as the other session links do
 * (migrations 23 and 117), so the database refuses a replaced session of another user. ON DELETE
 * SET NULL on the link column only: deleting the replaced session keeps the new one and its
 * transcript. The column is never filled from text.
 *
 * The down drops the column, its constraint and its index; no other data changes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "replacesSessionId" UUID`, {
    transaction,
  });
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_replaces_fkey"
     FOREIGN KEY ("replacesSessionId", "userId") REFERENCES "sessions" ("id", "userId")
     ON DELETE SET NULL ("replacesSessionId") ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the SET NULL on a replaced session's delete.
  await sequelize.query(
    `CREATE INDEX "sessions_replacesSessionId" ON "sessions" ("replacesSessionId")`,
    { transaction },
  );
};

// Dropping the column drops its constraint and index with it.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "replacesSessionId"`, {
    transaction,
  });
};
