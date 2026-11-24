import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The owner's pause of every session at once (users.allPausedAt, server/modules/sessions/pauseAll.ts):
 * the time Pause all was pressed, null while it is not in force. While it is set, no run starts for
 * any of the user's sessions and everything for them is held.
 *
 * Stored, not kept in memory, because the hub restarts to be redeployed and a pause the owner pressed
 * must come back paused (restoreAllPauses). Nullable with no default: every user from before it has
 * not paused everything, which is how they all read. A plain column on the user's own row; no other
 * data changes.
 *
 * The down drops the column; no other data changes.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "users" ADD COLUMN "allPausedAt" TIMESTAMP WITH TIME ZONE`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "users" DROP COLUMN "allPausedAt"`, { transaction });
};
