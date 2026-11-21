import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

export interface ArtifactVersionRow {
  artifactId: string;
  version: number;
  userId: number;
  content: string;
  sessionId: string | null;
  agentId: number | null;
  createdAt: Date;
}

export default class ArtifactVersion
  extends Model<ArtifactVersionRow, Partial<ArtifactVersionRow>>
  implements ArtifactVersionRow
{
  declare readonly artifactId: string;
  declare readonly version: number;
  declare readonly userId: number;
  declare readonly content: string;
  declare readonly sessionId: string | null;
  declare readonly agentId: number | null;
  declare readonly createdAt: Date;
}

ArtifactVersion.init(
  {
    artifactId: { type: DataTypes.UUID, primaryKey: true },
    version: { type: DataTypes.INTEGER, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    content: { type: DataTypes.TEXT, allowNull: false },
    sessionId: { type: DataTypes.UUID, allowNull: true },
    agentId: { type: DataTypes.BIGINT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  // a version is never changed, so no updatedAt
  { modelName: 'ArtifactVersion', tableName: 'artifactVersions', timestamps: false, sequelize },
);
