import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// Optional on create: the database makes the id and createdAt.
export interface ArtifactFrameRow {
  id: string;
  artifactId: string;
  userId: number;
  x: number;
  y: number;
  width: number;
  position: number;
  createdAt: Date;
}

export default class ArtifactFrame
  extends Model<ArtifactFrameRow, Partial<ArtifactFrameRow>>
  implements ArtifactFrameRow
{
  declare readonly id: string;
  declare readonly artifactId: string;
  declare readonly userId: number;
  declare readonly x: number;
  declare readonly y: number;
  declare readonly width: number;
  declare readonly position: number;
  declare readonly createdAt: Date;
}

ArtifactFrame.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    artifactId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    x: { type: DataTypes.DOUBLE, allowNull: false },
    y: { type: DataTypes.DOUBLE, allowNull: false },
    width: { type: DataTypes.DOUBLE, allowNull: false },
    position: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  // layout is edited in place and makes no version, so no updatedAt: the artifact's says when
  { modelName: 'ArtifactFrame', tableName: 'artifactFrames', timestamps: false, sequelize },
);
