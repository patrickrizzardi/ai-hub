import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentRuleAttributes } from '../../../shared/validation/AgentRule';

export default class AgentRule extends Model<AgentRuleAttributes> implements AgentRuleAttributes {
  declare readonly agentId: number;
  declare readonly ruleId: number;
  declare readonly userId: number;
}

AgentRule.init(
  {
    agentId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'agents', key: 'id' },
      onDelete: 'CASCADE',
    },
    ruleId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'rules', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The composite foreign keys (agentId, userId) and (ruleId, userId) in the migration make the
    // database reject a link between one user's agent and another user's rule.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
    },
  },
  {
    modelName: 'AgentRule', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentRules',
    timestamps: false,
    sequelize,
  },
);
