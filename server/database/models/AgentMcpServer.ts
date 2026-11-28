import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentMcpServerAttributes } from '../../../shared/validation/AgentMcpServer';

export default class AgentMcpServer
  extends Model<AgentMcpServerAttributes>
  implements AgentMcpServerAttributes
{
  declare readonly agentId: number;
  declare readonly mcpServerId: number;
  declare readonly userId: number;
}

AgentMcpServer.init(
  {
    agentId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'agents', key: 'id' },
      onDelete: 'CASCADE',
    },
    mcpServerId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'mcpServers', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The composite foreign keys (agentId, userId) and (mcpServerId, userId) in the migration make
    // the database reject a link between one user's agent and another user's server.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
    },
  },
  {
    modelName: 'AgentMcpServer', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentMcpServers',
    timestamps: false,
    sequelize,
  },
);
