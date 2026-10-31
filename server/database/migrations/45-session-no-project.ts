import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A session gets `noProject`: true for a session its owner started with no project
 * (modules/sessions/dispatch.ts), which runs in a scratch folder of its own
 * (modules/projects/workspace.ts). Its projectId is null like an orphan's, a session whose project
 * was deleted, and the flag is what tells the two apart: a no-project session resumes in its scratch
 * folder, an orphan is never resumed.
 *
 * NOT NULL with false as the default: every session from before this migration was started in a
 * project, and Postgres fills a constant default without rewriting the table. The down migration
 * drops the column, after which a no-project session reads as an orphan and is no longer resumed.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'noProject',
    { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('sessions', 'noProject', { transaction });
};
