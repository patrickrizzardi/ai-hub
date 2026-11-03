import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * rules.projectId and runbooks.projectId: a rule or runbook that belongs to one project
 * (library/agentLibrary.ts reachesSession). Null is a global item, as every item was before this
 * migration, and reaches an agent by attachment only. An item with a project reaches every session
 * in that project and no other, with no attachment; the library module refuses roles, hand
 * attachments and exclusions on it (library/projectItems.ts).
 *
 * The key carries userId like every key between owned rows, so an item can only name its own
 * user's project, and deleting the project deletes its items. The index serves the cascade and
 * the "this project's items" read every turn of a project session makes.
 *
 * What the database refuses on its own: an item naming another user's project, or a project that
 * does not exist.
 *
 * Adds a nullable column, a key and an index; every existing row stays a global item. The down
 * drops them, and with the column every item's project: those items become global and unattached,
 * so they reach no agent until someone attaches them.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const TABLES = ['rules', 'runbooks'] as const;

export const up = async (transaction: Transaction): Promise<void> => {
  for (const table of TABLES) {
    await run(transaction, `ALTER TABLE "${table}" ADD COLUMN "projectId" BIGINT`);
    await run(
      transaction,
      `ALTER TABLE "${table}" ADD CONSTRAINT "${table}_project_fkey"
         FOREIGN KEY ("projectId", "userId") REFERENCES "projects" ("id", "userId")
         ON DELETE CASCADE ON UPDATE CASCADE`,
    );
    await run(
      transaction,
      `CREATE INDEX "${table}_projectId_idx" ON "${table}" ("projectId") WHERE "projectId" IS NOT NULL`,
    );
  }
};

export const down = async (transaction: Transaction): Promise<void> => {
  for (const table of TABLES) {
    await run(transaction, `DROP INDEX "${table}_projectId_idx"`);
    await run(transaction, `ALTER TABLE "${table}" DROP CONSTRAINT "${table}_project_fkey"`);
    await run(transaction, `ALTER TABLE "${table}" DROP COLUMN "projectId"`);
  }
};
