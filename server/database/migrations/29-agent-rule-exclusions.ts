import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// A rule an agent gets through one of its roles and does not want (shared/validation/AgentRuleExclusion.ts). The row is the agent's own choice: it is not tied to the role, so it stays when the role changes.
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'agentRuleExclusions',
    {
      // The composite primary key makes each link unique and serves "an agent's exclusions".
      agentId: { type: DataTypes.BIGINT, primaryKey: true },
      ruleId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the two rows must belong to the same user: a link across users
  // is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "agentRuleExclusions" ADD CONSTRAINT "agentRuleExclusions_agentId_fkey"
     FOREIGN KEY ("agentId", "userId") REFERENCES "agents" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "agentRuleExclusions" ADD CONSTRAINT "agentRuleExclusions_ruleId_fkey"
     FOREIGN KEY ("ruleId", "userId") REFERENCES "rules" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup and the cascade delete from rules.
  await queryInterface.addIndex('agentRuleExclusions', ['ruleId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('agentRuleExclusions', { transaction });
};
