import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The owner's approval of a committed plan (server/modules/board/planApproval.ts).
 *
 * boardPlans.approval: null for a plan that is not gated, which is every plan from before this
 * migration and every plan written by anything but the three planning commits (rapid operational,
 * strategic, experiment). Those commits write 'approved', the owner having approved the whole draft
 * before they run; 'pending' (until the owner answers the plan's approval card, then 'approved' or
 * 'rejected') is what they wrote before the draft review became the approval. While a plan, or a
 * plan above it, is pending or rejected, none of its cards moves into a working status
 * (board/write.ts setStatus).
 *
 * boardPlans.approvalTaskId: the card that asks the owner, blocked on them, which the planning commit
 * files with the plan. The key carries userId like the board's other keys (migration 52), so a plan
 * can only name its own user's card; a card deleted (with its user) nulls only this column. One card
 * asks for one plan, which the unique index holds and the owner's answer looks the plan up by.
 *
 * Only adds: two nullable columns, two checks, a key and an index. No row is rewritten, so every
 * existing plan comes out not gated.
 *
 * The down refuses, naming how many, while any plan is still pending: code from before 94 reads no
 * hold, so dropping the columns would let every card of a plan the owner has not approved start.
 * The owner approves or rejects each of those first. Otherwise it drops the columns and with them every plan's
 * approved or rejected record; the approval cards stay as ordinary answered cards.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ADD COLUMN "approval" TEXT,
       ADD COLUMN "approvalTaskId" BIGINT,
       ADD CONSTRAINT "boardPlans_approval_check"
         CHECK ("approval" IN ('pending', 'approved', 'rejected')),
       ADD CONSTRAINT "boardPlans_approvalTask_check"
         CHECK ("approvalTaskId" IS NULL OR "approval" IS NOT NULL),
       ADD CONSTRAINT "boardPlans_approvalTask_fkey"
         FOREIGN KEY ("approvalTaskId", "userId") REFERENCES "tasks" ("id", "userId")
         ON DELETE SET NULL ("approvalTaskId") ON UPDATE CASCADE`,
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "boardPlans_approvalTaskId" ON "boardPlans" ("approvalTaskId")
       WHERE "approvalTaskId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `DO $$
     DECLARE held BIGINT;
     BEGIN
       SELECT count(*) INTO held FROM "boardPlans" WHERE "approval" = 'pending';
       IF held > 0 THEN
         RAISE EXCEPTION '% board plan(s) await the owner''s approval; approve or reject each before rolling this migration back, since the code before it would let their cards start', held;
       END IF;
     END $$`,
  );
  await run(transaction, `DROP INDEX "boardPlans_approvalTaskId"`);
  await run(
    transaction,
    `ALTER TABLE "boardPlans" DROP CONSTRAINT "boardPlans_approvalTask_fkey",
       DROP CONSTRAINT "boardPlans_approvalTask_check",
       DROP CONSTRAINT "boardPlans_approval_check",
       DROP COLUMN "approvalTaskId", DROP COLUMN "approval"`,
  );
};
