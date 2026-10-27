import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agentProjects',
    {
      // The composite primary key makes each link unique and serves "a agent's projects".
      agentId: { type: DataTypes.BIGINT, primaryKey: true },
      projectId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the agent and the project must belong to the same user: a
  // link across users is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "agentProjects" ADD CONSTRAINT "agentProjects_agent_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "agentProjects" ADD CONSTRAINT "agentProjects_project_fkey"
     FOREIGN KEY ("projectId", "userId") REFERENCES "projects" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup ("agents with this project") and the cascade delete from projects.
  await queryInterface.addIndex('agentProjects', ['projectId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agentProjects', { transaction });
};
