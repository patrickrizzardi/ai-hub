import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentProjectAttributes } from '../../../shared/validation/AgentProject';

export default class AgentProject
  extends Model<AgentProjectAttributes>
  implements AgentProjectAttributes
{
  declare readonly agentId: number;
  declare readonly projectId: number;
  declare readonly userId: number;
}

AgentProject.init(
  {
    agentId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'agents', key: 'id' },
      onDelete: 'CASCADE',
    },
    projectId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'projects', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The composite foreign keys (agentId, userId) and (projectId, userId) in the migration make the
    // database reject a link between one user's agent and another user's project.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
    },
  },
  {
    modelName: 'AgentProject', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentProjects',
    timestamps: false,
    sequelize,
  },
);
