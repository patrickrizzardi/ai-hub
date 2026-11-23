import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { MarkShape } from '../../../shared/validation/Artifact';

export interface ArtifactMarkRow {
  id: number;
  artifactId: string;
  frameId: string;
  userId: number;
  number: number;
  version: number;
  shape: MarkShape;
  comment: string;
  elementSelector: string | null;
  elementSnippet: string | null;
  createdAt: Date;
  sentAt: Date | null;
  sentSessionId: string | null;
}

export default class ArtifactMark
  extends Model<ArtifactMarkRow, Partial<ArtifactMarkRow>>
  implements ArtifactMarkRow
{
  declare readonly id: number;
  declare readonly artifactId: string;
  declare readonly frameId: string;
  declare readonly userId: number;
  declare readonly number: number;
  declare readonly version: number;
  declare readonly shape: MarkShape;
  declare readonly comment: string;
  declare readonly elementSelector: string | null;
  declare readonly elementSnippet: string | null;
  declare readonly createdAt: Date;
  declare readonly sentAt: Date | null;
  declare readonly sentSessionId: string | null;
}

ArtifactMark.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    artifactId: { type: DataTypes.UUID, allowNull: false },
    frameId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    number: { type: DataTypes.INTEGER, allowNull: false },
    version: { type: DataTypes.INTEGER, allowNull: false },
    shape: { type: DataTypes.JSONB, allowNull: false },
    comment: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
    elementSelector: { type: DataTypes.TEXT, allowNull: true },
    elementSnippet: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    sentAt: { type: DataTypes.DATE, allowNull: true },
    sentSessionId: { type: DataTypes.UUID, allowNull: true },
  },
  // a mark is written once and only ever marked sent, so no updatedAt
  { modelName: 'ArtifactMark', tableName: 'artifactMarks', timestamps: false, sequelize },
);
