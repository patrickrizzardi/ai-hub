import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Drops the org-wide spend cap migration 91 added to orgSettings (spendCapCents, spendCapCurrency,
 * spendCapPeriod and their four checks). A spend cap belongs to a product, not the org: it is the
 * owner's answer to a strategic plan's S2, quoted or approved, and stored with that plan
 * (shared/planning/strategic.ts), which its experiment rounds are held to. Nothing reads or writes
 * the columns any more.
 *
 * What the up loses is every row's stored cap; the live rows hold only the default (0, with no
 * currency or period), since nothing but the removed owner route ever wrote one. The down adds the
 * columns and checks back as 91 made them, every row at 0 with no currency or period.
 * planSessions.parentPlanId and lineKey, also from 91, stay.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "orgSettings" DROP CONSTRAINT "orgSettings_spendCap_complete",
       DROP CONSTRAINT "orgSettings_spendCapPeriod_check",
       DROP CONSTRAINT "orgSettings_spendCapCurrency_check",
       DROP CONSTRAINT "orgSettings_spendCap_check",
       DROP COLUMN "spendCapPeriod", DROP COLUMN "spendCapCurrency", DROP COLUMN "spendCapCents"`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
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
};
