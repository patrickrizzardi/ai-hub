import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'projects',
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      userId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      // The Claude account this project runs on. Switchable, and NULL when unassigned.
      accountId: { type: DataTypes.BIGINT, allowNull: true },
      name: { type: DataTypes.STRING, allowNull: false },
      githubUrl: { type: DataTypes.TEXT, allowNull: true },
      workspacePath: { type: DataTypes.TEXT, allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Serves "a user's projects" and the cascade delete.
  await queryInterface.addIndex('projects', ['userId'], { transaction });
  // Serves "projects on this account" and the SET NULL when that account is deleted.
  await queryInterface.addIndex('projects', ['accountId'], { transaction });
  // Carrying userId, the key only matches an account the project's owner holds. Deleting the
  // account unassigns the project rather than deleting it: SET NULL on accountId alone, since
  // userId must stay (Postgres 15+ column list).
  await sequelize.query(
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_account_fkey"
     FOREIGN KEY ("accountId", "userId") REFERENCES "accounts" ("id", "userId")
     ON DELETE SET NULL ("accountId") ON UPDATE CASCADE`,
    { transaction },
  );
  // A project lives on GitHub, in a local workspace, or both (a local clone); never neither.
  await sequelize.query(
    `ALTER TABLE "projects" ADD CONSTRAINT "projects_location_check"
     CHECK (num_nonnulls("githubUrl", "workspacePath") >= 1)`,
    { transaction },
  );
  // Target of projectTags' and agentProjects' composite foreign keys; see 3-rules.
  await queryInterface.addConstraint('projects', {
    type: 'unique',
    name: 'projects_id_userId_key',
    fields: ['id', 'userId'],
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('projects', { transaction });
};
