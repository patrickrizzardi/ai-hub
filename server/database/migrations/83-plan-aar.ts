import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A plan's after action review (server/modules/board/aar.ts).
 *
 * boardPlans.aarStartedAt: when the hub woke the plan's leader with the review, which it does once,
 * when the plan's last card reaches done or cancelled; null for every plan from before this
 * migration and for a plan not reviewed yet.
 * boardPlans.aar: the leader's submitted review (shared/validation/Aar.ts StoredAar), a JSON
 * object; null until submitted.
 *
 * Only adds: two nullable columns. The down drops them and any review stored in them.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ADD COLUMN "aarStartedAt" TIMESTAMPTZ, ADD COLUMN "aar" JSONB,
       ADD CONSTRAINT "boardPlans_aar_check" CHECK ("aar" IS NULL OR jsonb_typeof("aar") = 'object')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" DROP CONSTRAINT "boardPlans_aar_check",
       DROP COLUMN "aar", DROP COLUMN "aarStartedAt"`,
  );
};
