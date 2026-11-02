import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A project gets a one-line description (shared/validation/Project.ts), which agents read in
 * list_projects. TEXT NOT NULL DEFAULT '', '' meaning none: every existing project starts with
 * none, and the schema caps a saved one at 255 characters on one line, as a rule's or a runbook's
 * description is. The down drops the column, and with it every description written since.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "projects" ADD COLUMN "description" TEXT NOT NULL DEFAULT ''`,
    {
      transaction,
    },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('ALTER TABLE "projects" DROP COLUMN "description"', { transaction });
};
