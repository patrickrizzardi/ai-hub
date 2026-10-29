import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentRunbookExclusionAttributes } from '../../../shared/validation/AgentRunbookExclusion';

export default class AgentRunbookExclusion
  extends Model<AgentRunbookExclusionAttributes>
  implements AgentRunbookExclusionAttributes
{
  declare readonly agentId: number;
  declare readonly runbookId: number;
  declare readonly userId: number;
}

AgentRunbookExclusion.init(
  {
    agentId: { type: DataTypes.BIGINT, primaryKey: true },
    runbookId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'AgentRunbookExclusion', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentRunbookExclusions',
    timestamps: false,
    sequelize,
  },
);
