import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The hub's own settings (shared/validation/HubSettings.ts): one row for the whole hub, one
 * nullable column per setting. Null means nothing is stored, so the environment variable or the
 * default applies (server/modules/settings/hubSettings.ts); the row exists from the start, so a
 * read or an update never has to create it.
 *
 * The single row is the database's to keep: the key is fixed at 1 by a CHECK, so a second row
 * cannot be inserted. The bounds of each value are checked by the reader and the PATCH route, not
 * here, so they live in one place; a value out of bounds written by hand is ignored with a warning.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "hubSettings" (
       "id" SMALLINT PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
       "maxRunningSessions" INTEGER,
       "waitTimeoutSeconds" INTEGER,
       "runNudgeSeconds" INTEGER,
       "contextNudgeTokens" INTEGER,
       "stallSeconds" INTEGER,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
     )`,
    { transaction },
  );
  await sequelize.query(`INSERT INTO "hubSettings" ("id") VALUES (1)`, { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "hubSettings"', { transaction });
};
