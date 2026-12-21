import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// Optional on create: the database makes the id, the time columns, latestVersion's default and archivedAt (null).
export interface ArtifactRow {
  id: string;
  userId: number;
  projectId: number | null;
  title: string;
  createdBySessionId: string | null;
  chatSessionId: string | null;
  createdByAgentId: number | null;
  latestVersion: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export default class Artifact
  extends Model<ArtifactRow, Partial<ArtifactRow>>
  implements ArtifactRow
{
  declare readonly id: string;
  declare readonly userId: number;
  declare readonly projectId: number | null;
  declare readonly title: string;
  declare readonly createdBySessionId: string | null;
  declare readonly chatSessionId: string | null;
  declare readonly createdByAgentId: number | null;
  declare readonly latestVersion: number;
  declare readonly archivedAt: Date | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Artifact.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    // The composite keys in migration 121 carry userId, so an artifact can only name its own
    // user's project, session and agent.
    userId: { type: DataTypes.BIGINT, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    createdBySessionId: { type: DataTypes.UUID, allowNull: true },
    chatSessionId: { type: DataTypes.UUID, allowNull: true },
    createdByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    latestVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    archivedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'Artifact', tableName: 'artifacts', timestamps: true, sequelize },
);
