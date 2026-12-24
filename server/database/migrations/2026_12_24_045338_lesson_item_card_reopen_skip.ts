import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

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
         OR ("aarItemKind" IS NOT NULL AND "aarItemKind" IN ('cause', 'sustain', 'improve', 'wentRight')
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
