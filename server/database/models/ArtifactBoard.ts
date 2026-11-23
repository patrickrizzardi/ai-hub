import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// Optional on create: the database makes the id and the time columns.
export interface ArtifactBoardRow {
  id: string;
  userId: number;
  projectId: number | null;
  title: string;
  createdBySessionId: string | null;
  createdByAgentId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export default class ArtifactBoard
  extends Model<ArtifactBoardRow, Partial<ArtifactBoardRow>>
  implements ArtifactBoardRow
{
  declare readonly id: string;
  declare readonly userId: number;
  declare readonly projectId: number | null;
  declare readonly title: string;
  declare readonly createdBySessionId: string | null;
  declare readonly createdByAgentId: number | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

ArtifactBoard.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    // The composite keys in migration 122 carry userId, so a board can only name its own user's
    // project, session and agent.
    userId: { type: DataTypes.BIGINT, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    createdBySessionId: { type: DataTypes.UUID, allowNull: true },
    createdByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'ArtifactBoard', tableName: 'artifactBoards', timestamps: true, sequelize },
);
