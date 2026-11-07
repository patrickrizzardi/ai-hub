import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The Editor's settings of each user (modules/editor/settings.ts): one row per user, applied to
 * every editor that user opens, in every project.
 *
 * editorSettings.settings: the user's VS Code settings that differ from the hub's defaults, a JSON
 * object of setting name to a boolean, number or string. Only names on the hub's allowlist reach it
 * (settings.ts filterSettings), since the sandbox writes the file they are read back from; the
 * database holds only the shape. No row means the hub's defaults alone. Deleting the user deletes
 * the row.
 *
 * Only adds: one table. The down drops it and every stored setting with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "editorSettings" (
       "userId" BIGINT PRIMARY KEY,
       "settings" JSONB NOT NULL DEFAULT '{}',
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "editorSettings_user_fkey" FOREIGN KEY ("userId")
         REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "editorSettings_settings_check" CHECK (jsonb_typeof("settings") = 'object')
     )`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "editorSettings"');
};
