import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * A project's clone runs after the request that created it answers, so the row says where it is:
 * `status` is 'cloning' until git finishes, then 'ready' or 'failed', and `failure` holds the
 * fixed text a user may be shown when it failed. Every row that exists today is a finished
 * workspace, so it starts 'ready'. The values are checked here and changing them is a new
 * migration, like agents' model list (5-agents).
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'projects',
    'status',
    { type: DataTypes.STRING, allowNull: false, defaultValue: 'ready' },
    { transaction },
  );
  await queryInterface.addColumn(
    'projects',
    'failure',
    { type: DataTypes.TEXT, allowNull: true },
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_status_check"
     CHECK ("status" IN ('cloning', 'ready', 'failed'))`,
    { transaction },
  );
  // A failure is recorded exactly when the status is 'failed'.
  await sequelize.query(
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_failure_check"
     CHECK (("status" = 'failed') = ("failure" IS NOT NULL))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.removeColumn('projects', 'failure', { transaction });
  await queryInterface.removeColumn('projects', 'status', { transaction });
};
