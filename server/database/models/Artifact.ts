import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ArtifactKind } from '../../../shared/validation/Artifact';

// Optional on create: the database makes the id, the time columns and latestVersion's default.
export interface ArtifactRow {
  id: string;
  userId: number;
  projectId: number | null;
  title: string;
  kind: ArtifactKind;
  createdBySessionId: string | null;
  createdByAgentId: number | null;
  latestVersion: number;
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
  declare readonly kind: ArtifactKind;
  declare readonly createdBySessionId: string | null;
  declare readonly createdByAgentId: number | null;
  declare readonly latestVersion: number;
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
    kind: { type: DataTypes.TEXT, allowNull: false },
    createdBySessionId: { type: DataTypes.UUID, allowNull: true },
    createdByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    latestVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'Artifact', tableName: 'artifacts', timestamps: true, sequelize },
);
