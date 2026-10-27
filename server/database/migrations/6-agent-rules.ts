import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agentRules',
    {
      // The composite primary key makes each link unique and serves "an agent's rules".
      agentId: { type: DataTypes.BIGINT, primaryKey: true },
      ruleId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the agent and the rule must belong to the same user: a link
  // from one user's agent to another user's rule is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "agentRules" ADD CONSTRAINT "agentRules_agent_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "agentRules" ADD CONSTRAINT "agentRules_rule_fkey"
     FOREIGN KEY ("ruleId", "userId") REFERENCES "rules" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup ("agents using this rule") and the cascade delete from rules.
  await queryInterface.addIndex('agentRules', ['ruleId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agentRules', { transaction });
};
