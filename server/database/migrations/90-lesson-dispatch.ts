import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Where an approved lesson was sent (POST /lessons/:id/send, modules/board/lessonSend.ts).
 *
 * lessons.dispatchedSessionId: the session the owner sent the lesson to, held to the lesson's own
 * user by the (id, userId) key of sessions, as instanceSessionId is. Deleting that session nulls this
 * column alone and leaves the lesson, so the lesson still reads as sent, to a session that is gone.
 * lessons.dispatchedAt: when it was sent; set once, never cleared, so a lesson is sent at most once.
 * A session id is never stored without its time.
 *
 * Only adds: two nullable columns, their check, their key and an index for the key's deletes. Every
 * lesson from before reads as never sent. The down drops them, and with them where each lesson went.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "lessons" ADD COLUMN "dispatchedSessionId" UUID,
       ADD COLUMN "dispatchedAt" TIMESTAMPTZ,
       ADD CONSTRAINT "lessons_dispatched_check"
         CHECK ("dispatchedSessionId" IS NULL OR "dispatchedAt" IS NOT NULL),
       ADD CONSTRAINT "lessons_dispatchedSession_fkey" FOREIGN KEY ("dispatchedSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("dispatchedSessionId")
         ON UPDATE CASCADE`,
  );
  // a session's delete finds the lessons sent to it without reading every lesson
  await run(
    transaction,
    `CREATE INDEX "lessons_dispatchedSessionId" ON "lessons" ("dispatchedSessionId")
       WHERE "dispatchedSessionId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP INDEX "lessons_dispatchedSessionId"');
  await run(
    transaction,
    `ALTER TABLE "lessons" DROP CONSTRAINT "lessons_dispatchedSession_fkey",
       DROP CONSTRAINT "lessons_dispatched_check",
       DROP COLUMN "dispatchedAt", DROP COLUMN "dispatchedSessionId"`,
  );
};
