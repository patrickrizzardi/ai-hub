import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// An agent's roles: the agent gets the rules and runbooks that share a role with it.
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agentRoles',
    {
      // The composite primary key makes each link unique and serves "an agent's roles".
      agentId: { type: DataTypes.BIGINT, primaryKey: true },
      roleId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the two rows must belong to the same user: a link across users
  // is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "agentRoles" ADD CONSTRAINT "agentRoles_agentId_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "agentRoles" ADD CONSTRAINT "agentRoles_roleId_fkey"
     FOREIGN KEY ("roleId", "userId") REFERENCES "roles" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup and the cascade delete from roles.
  await queryInterface.addIndex('agentRoles', ['roleId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agentRoles', { transaction });
};
