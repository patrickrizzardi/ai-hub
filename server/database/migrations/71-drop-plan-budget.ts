import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Drops a plan's budget: boardPlans."budgetMinutes" and "budgetCostUsd" with their check
 * (boardPlans_budget_check), which migration 62 added. A budget was a guess the plan stated at
 * commit and nothing enforced or read back, so the planning questions no longer ask for it
 * (shared/planning/sequences.ts O11) and the plan record no longer carries it.
 *
 * Every plan's budget is lost: the up deletes the values with the columns. The down adds the
 * columns and the check back empty (null on every row), so a plan's budget cannot be recovered
 * by rolling back.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "boardPlans"
       DROP CONSTRAINT "boardPlans_budget_check",
       DROP COLUMN "budgetMinutes",
       DROP COLUMN "budgetCostUsd"`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "boardPlans"
       ADD COLUMN "budgetMinutes" INTEGER,
       ADD COLUMN "budgetCostUsd" NUMERIC,
       ADD CONSTRAINT "boardPlans_budget_check"
         CHECK ("budgetMinutes" >= 0 AND "budgetCostUsd" >= 0)`,
    { transaction },
  );
};
