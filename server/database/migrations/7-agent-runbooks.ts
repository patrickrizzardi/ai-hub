import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agentRunbooks',
    {
      // The composite primary key makes each link unique and serves "an agent's runbooks".
      agentId: { type: DataTypes.BIGINT, primaryKey: true },
      runbookId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the agent and the runbook must belong to the same user: a link
  // from one user's agent to another user's runbook is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "agentRunbooks" ADD CONSTRAINT "agentRunbooks_agent_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "agentRunbooks" ADD CONSTRAINT "agentRunbooks_runbook_fkey"
     FOREIGN KEY ("runbookId", "userId") REFERENCES "runbooks" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup ("agents using this runbook") and the cascade delete from runbooks.
  await queryInterface.addIndex('agentRunbooks', ['runbookId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agentRunbooks', { transaction });
};
