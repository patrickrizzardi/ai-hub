import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The planner's reading of a plan's intent (shared/validation/Board.ts IntentReadingSchema).
 *
 * boardPlans.intentReading: how the planner reads the owner's intent and what it is not sure about,
 * written at the plan's commit from the mission answer (planning/rapid.ts finishRapid), a JSON
 * object `{ reading, unsure, writtenAt }`; null for a plan from before this migration and for a
 * plan whose session has not committed. It is the planner's own words, kept apart from the owner's
 * intent in boardPlans.paragraphs.
 *
 * Only adds: one nullable column. The down drops it and any reading stored in it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" ADD COLUMN "intentReading" JSONB,
       ADD CONSTRAINT "boardPlans_intentReading_check"
         CHECK ("intentReading" IS NULL OR jsonb_typeof("intentReading") = 'object')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "boardPlans" DROP CONSTRAINT "boardPlans_intentReading_check",
       DROP COLUMN "intentReading"`,
  );
};
