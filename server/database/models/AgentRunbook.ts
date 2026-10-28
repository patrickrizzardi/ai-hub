import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentRunbookAttributes } from '../../../shared/validation/AgentRunbook';

export default class AgentRunbook
  extends Model<AgentRunbookAttributes>
  implements AgentRunbookAttributes
{
  declare readonly agentId: number;
  declare readonly runbookId: number;
  declare readonly userId: number;
}

AgentRunbook.init(
  {
    agentId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'agents', key: 'id' },
      onDelete: 'CASCADE',
    },
    runbookId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'runbooks', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The composite foreign keys (agentId, userId) and (runbookId, userId) in the migration make the
    // database reject a link between one user's agent and another user's runbook.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
    },
  },
  {
    modelName: 'AgentRunbook', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentRunbooks',
    timestamps: false,
    sequelize,
  },
);
