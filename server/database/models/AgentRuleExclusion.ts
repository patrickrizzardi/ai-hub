import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentRuleExclusionAttributes } from '../../../shared/validation/AgentRuleExclusion';

export default class AgentRuleExclusion
  extends Model<AgentRuleExclusionAttributes>
  implements AgentRuleExclusionAttributes
{
  declare readonly agentId: number;
  declare readonly ruleId: number;
  declare readonly userId: number;
}

AgentRuleExclusion.init(
  {
    agentId: { type: DataTypes.BIGINT, primaryKey: true },
    ruleId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'AgentRuleExclusion', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentRuleExclusions',
    timestamps: false,
    sequelize,
  },
);
