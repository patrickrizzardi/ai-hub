import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// A runbook an agent gets through one of its roles and does not want; see 29.
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agentRunbookExclusions',
    {
      // The composite primary key makes each link unique and serves "an agent's exclusions".
      agentId: { type: DataTypes.BIGINT, primaryKey: true },
      runbookId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the two rows must belong to the same user: a link across users
  // is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "agentRunbookExclusions" ADD CONSTRAINT "agentRunbookExclusions_agentId_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "agentRunbookExclusions" ADD CONSTRAINT "agentRunbookExclusions_runbookId_fkey"
     FOREIGN KEY ("runbookId", "userId") REFERENCES "runbooks" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup and the cascade delete from runbooks.
  await queryInterface.addIndex('agentRunbookExclusions', ['runbookId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agentRunbookExclusions', { transaction });
};
