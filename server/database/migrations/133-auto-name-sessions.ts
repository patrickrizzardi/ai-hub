import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Haiku names new sessions becomes one hub setting. Adds hubSettings.autoNameSessions
 * (shared/validation/HubSettings.ts): whether a session the owner starts with a message of their
 * own is renamed once, in the background, to a 1 to 5 word title made by Haiku. Null until the
 * owner stores a value; null means HUB_AUTO_NAME_SESSIONS, else off.
 *
 * Nothing existing is changed or lost. The down drops the column and whatever the owner stored in
 * it, which puts the setting back to its default (off).
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "hubSettings" ADD COLUMN "autoNameSessions" BOOLEAN`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "hubSettings" DROP COLUMN "autoNameSessions"`, {
    transaction,
  });
};
