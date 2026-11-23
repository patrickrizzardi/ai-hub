import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

export interface ArtifactBoardFrameRow {
  boardId: string;
  artifactId: string;
  userId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  createdAt: Date;
}

export default class ArtifactBoardFrame
  extends Model<ArtifactBoardFrameRow, Partial<ArtifactBoardFrameRow>>
  implements ArtifactBoardFrameRow
{
  declare readonly boardId: string;
  declare readonly artifactId: string;
  declare readonly userId: number;
  declare readonly x: number;
  declare readonly y: number;
  declare readonly width: number;
  declare readonly height: number;
  declare readonly createdAt: Date;
}

ArtifactBoardFrame.init(
  {
    boardId: { type: DataTypes.UUID, primaryKey: true },
    artifactId: { type: DataTypes.UUID, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    x: { type: DataTypes.DOUBLE, allowNull: false },
    y: { type: DataTypes.DOUBLE, allowNull: false },
    width: { type: DataTypes.DOUBLE, allowNull: false },
    height: { type: DataTypes.DOUBLE, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  // placements are edited in place and the board's updatedAt says when, so no updatedAt here
  {
    modelName: 'ArtifactBoardFrame',
    tableName: 'artifactBoardFrames',
    timestamps: false,
    sequelize,
  },
);
