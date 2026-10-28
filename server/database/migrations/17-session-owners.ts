import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// Who a session belongs to and what it runs: its user, the agent it runs, and the one project it
// runs in. Nullable: rows from before this migration have none of them, and deleting the agent or
// the project keeps the session's history while leaving it unable to resume.
export const up = async (transaction: Transaction): Promise<void> => {
  for (const column of ['userId', 'agentId', 'projectId']) {
    await queryInterface.addColumn(
      'sessions',
      column,
      { type: DataTypes.BIGINT, allowNull: true },
      { transaction },
    );
  }
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_fkey"
     FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Each composite key carries userId, so the account, the agent and the project must all belong
  // to the session's user: the database refuses a session that mixes users. The targets are the
  // (id, userId) unique constraints of migrations 2, 5 and 12. A deleted agent or project nulls
  // only its own column (Postgres 15+ column list), so userId and the history stay.
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_account_user_fkey"
     FOREIGN KEY ("accountId", "userId") REFERENCES "accounts" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_agent_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE SET NULL ("agentId") ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_project_fkey"
     FOREIGN KEY ("projectId", "userId") REFERENCES "projects" ("id", "userId")
     ON DELETE SET NULL ("projectId") ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves "this user's recent sessions" and the cascade from users.
  await queryInterface.addIndex('sessions', {
    name: 'sessions_userId_updatedAt',
    fields: ['userId', { name: 'updatedAt', order: 'DESC' }],
    transaction,
  });
  // Serve the SET NULL when an agent or a project is deleted.
  await queryInterface.addIndex('sessions', ['agentId'], {
    name: 'sessions_agentId',
    transaction,
  });
  await queryInterface.addIndex('sessions', ['projectId'], {
    name: 'sessions_projectId',
    transaction,
  });
};

// Dropping the columns drops their constraints and indexes with them.
export const down = async (transaction: Transaction): Promise<void> => {
  for (const column of ['projectId', 'agentId', 'userId']) {
    await queryInterface.removeColumn('sessions', column, { transaction });
  }
};
