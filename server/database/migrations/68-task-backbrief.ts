import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A card's latest backbrief (server/modules/board/backbrief.ts): tasks.backbrief, the JSON object
 * the hub writes when a worker accepts the card with accept_task, holding the worker's confirmation,
 * backbrief and ambiguity list, which agent and session wrote it and when, who the accept waited on
 * and why, and where it stands (shared/validation/Backbrief.ts TaskBackbriefSchema). Null until the
 * card is first accepted with one, so every card from before this migration stays null. A check keeps
 * the column an object, so a reader never meets a bare string or array.
 *
 * Adds one nullable column and its check. The down drops them and with them every card's stored
 * backbrief, and the record of which cards wait on their leader's answer to one (such a card is left
 * blocked with the hub's reason, which code from before 68 reads as an ordinary blocked card).
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks" ADD COLUMN "backbrief" JSONB,
       ADD CONSTRAINT "tasks_backbrief_object"
         CHECK ("backbrief" IS NULL OR jsonb_typeof("backbrief") = 'object')`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "tasks" DROP CONSTRAINT "tasks_backbrief_object", DROP COLUMN "backbrief"`,
  );
};
