import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The brief a session was dispatched with (sessions.originalBrief, written by
 * server/modules/sessions/dispatch.ts for a new agent a dispatch_agent call started, a replacement
 * dispatch included): the call's `text` exactly as given, nothing the hub added. A hand-off copies
 * it to the successor (handOff.ts), so a chain of hand-offs keeps the first brief and each
 * successor's first message carries it.
 *
 * Nullable with no default: a session the owner started has no brief, and neither has any row from
 * before this migration; a successor's first message then says no original brief is recorded.
 *
 * The down drops the column; no other data changes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" ADD COLUMN "originalBrief" TEXT`, { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "originalBrief"`, { transaction });
};
