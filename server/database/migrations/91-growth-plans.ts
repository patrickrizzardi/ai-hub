import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The owner's spend cap, and the parent line a planning session plans (shared/planning/strategic.ts,
 * experiment.ts).
 *
 * orgSettings.spendCapCents: the most a strategic plan and its child plans may commit, in
 * hundredths of spendCapCurrency, per spendCapPeriod. Only the owner sets it (PUT /org/spend-cap,
 * modules/org/spendCap.ts); a planner's answer can restate or lower it, never raise it. 0 for every
 * row, and no row reads as 0 too, so nothing may be committed until the owner sets a cap. A cap
 * above 0 carries its currency (three capitals) and its period.
 *
 * planSessions.parentPlanId and lineKey: the strategic plan and its line of effort a child
 * session plans, set when plan_start names them; null for every session before this migration and
 * for any session started with neither. Held to the session's own user by the (id, userId) key of
 * boardPlans; deleting the parent nulls parentPlanId alone, so a line key with no parent reads as
 * a parent that is gone. A parent never stands without its line.
 *
 * Only adds: columns with their checks, a key and an index for the key's deletes. Nothing existing
 * is rewritten. The down drops them, and with them the owner's cap and which line each child
 * session planned.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "orgSettings" ADD COLUMN "spendCapCents" BIGINT NOT NULL DEFAULT 0,
       ADD COLUMN "spendCapCurrency" TEXT,
       ADD COLUMN "spendCapPeriod" TEXT,
       ADD CONSTRAINT "orgSettings_spendCap_check" CHECK ("spendCapCents" >= 0),
       ADD CONSTRAINT "orgSettings_spendCapCurrency_check"
         CHECK ("spendCapCurrency" ~ '^[A-Z]{3}$'),
       ADD CONSTRAINT "orgSettings_spendCapPeriod_check"
         CHECK ("spendCapPeriod" IN ('once', 'week', 'month', 'quarter', 'year')),
       ADD CONSTRAINT "orgSettings_spendCap_complete" CHECK (
         "spendCapCents" = 0 OR ("spendCapCurrency" IS NOT NULL AND "spendCapPeriod" IS NOT NULL))`,
  );
  await run(
    transaction,
    `ALTER TABLE "planSessions" ADD COLUMN "parentPlanId" BIGINT,
       ADD COLUMN "lineKey" TEXT,
       ADD CONSTRAINT "planSessions_line_check"
         CHECK ("parentPlanId" IS NULL OR "lineKey" IS NOT NULL),
       ADD CONSTRAINT "planSessions_parentPlan_fkey" FOREIGN KEY ("parentPlanId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE SET NULL ("parentPlanId")
         ON UPDATE CASCADE`,
  );
  // a plan's delete, and plan_start's check for a line's open child, find these without a scan
  await run(
    transaction,
    `CREATE INDEX "planSessions_parentPlanId" ON "planSessions" ("parentPlanId", "lineKey")
       WHERE "parentPlanId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP INDEX "planSessions_parentPlanId"');
  await run(
    transaction,
    `ALTER TABLE "planSessions" DROP CONSTRAINT "planSessions_parentPlan_fkey",
       DROP CONSTRAINT "planSessions_line_check",
       DROP COLUMN "lineKey", DROP COLUMN "parentPlanId"`,
  );
  await run(
    transaction,
    `ALTER TABLE "orgSettings" DROP CONSTRAINT "orgSettings_spendCap_complete",
       DROP CONSTRAINT "orgSettings_spendCapPeriod_check",
       DROP CONSTRAINT "orgSettings_spendCapCurrency_check",
       DROP CONSTRAINT "orgSettings_spendCap_check",
       DROP COLUMN "spendCapPeriod", DROP COLUMN "spendCapCurrency", DROP COLUMN "spendCapCents"`,
  );
};
