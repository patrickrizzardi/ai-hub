import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The Lessons page's links (modules/board/lessons.ts, lessonDecisions.ts, aarAsk.ts).
 *
 * lessons.aarItemKind and aarItemNumber: the review item a lesson answers, a cause, sustain,
 * improve or wentRight entry of its from plan's stored review by its 1-based place (the stored
 * review never changes, so the place never moves). Both set or both null. Every lesson from before
 * is null, which reads as "not tied to an item": no link is guessed.
 *
 * lessons.cardTaskId: the card the owner made from the lesson, held to the lesson's own user by the
 * (id, userId) key of tasks, as instanceTaskId is. Deleting the card nulls this column alone and
 * leaves the lesson.
 *
 * lessons.rejectedFromStatus and rejectedFromReason: what the owner's reject archived the lesson
 * out of, so a reopen restores it exactly (a parked lesson keeps its parked reason). Only on an
 * archived lesson.
 *
 * boardPlans.aarSkippedAt: when the owner skipped the plan's review; null when never, or undone.
 *
 * Only adds nullable columns, their checks, one key and one index. No row is lost or rewritten. The
 * down drops them, and with them every item link, card link, stored earlier status and skip.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "lessons"
       ADD COLUMN "aarItemKind" TEXT,
       ADD COLUMN "aarItemNumber" INTEGER,
       ADD COLUMN "cardTaskId" BIGINT,
       ADD COLUMN "rejectedFromStatus" TEXT,
       ADD COLUMN "rejectedFromReason" TEXT,
       ADD CONSTRAINT "lessons_aarItem_check" CHECK (
         ("aarItemKind" IS NULL AND "aarItemNumber" IS NULL)
         OR ("aarItemKind" IN ('cause', 'sustain', 'improve', 'wentRight')
             AND "aarItemNumber" IS NOT NULL AND "aarItemNumber" >= 1)),
       ADD CONSTRAINT "lessons_rejectedFrom_check" CHECK (
         ("rejectedFromStatus" IS NULL AND "rejectedFromReason" IS NULL)
         OR ("status" = 'archived' AND "rejectedFromStatus" IS NOT NULL
             AND "rejectedFromStatus" IN ('pending', 'parked', 'approved'))),
       ADD CONSTRAINT "lessons_cardTask_fkey" FOREIGN KEY ("cardTaskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE SET NULL ("cardTaskId") ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE INDEX "lessons_cardTaskId" ON "lessons" ("cardTaskId") WHERE "cardTaskId" IS NOT NULL`,
  );
  await run(transaction, `ALTER TABLE "boardPlans" ADD COLUMN "aarSkippedAt" TIMESTAMPTZ`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "boardPlans" DROP COLUMN "aarSkippedAt"`);
  await run(transaction, `DROP INDEX "lessons_cardTaskId"`);
  await run(
    transaction,
    `ALTER TABLE "lessons"
       DROP CONSTRAINT "lessons_cardTask_fkey",
       DROP CONSTRAINT "lessons_rejectedFrom_check",
       DROP CONSTRAINT "lessons_aarItem_check",
       DROP COLUMN "rejectedFromReason",
       DROP COLUMN "rejectedFromStatus",
       DROP COLUMN "cardTaskId",
       DROP COLUMN "aarItemNumber",
       DROP COLUMN "aarItemKind"`,
  );
};
