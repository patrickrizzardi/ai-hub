import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { MarkShape, MarkSource } from '../../../shared/validation/Artifact';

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
  source: MarkSource;
  authorEmail: string | null;
  authorName: string | null;
  guestId: string | null;
  shareId: string | null;
  submissionId: string | null;
  deletedAt: Date | null;
  deletedBy: string | null;
  deletionSentAt: Date | null;
  editedAt: Date | null;
  editedByOwner: boolean;
  sentComment: string | null;
  sentShape: MarkShape | null;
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
  declare readonly source: MarkSource;
  declare readonly authorEmail: string | null;
  declare readonly authorName: string | null;
  declare readonly guestId: string | null;
  declare readonly shareId: string | null;
  declare readonly submissionId: string | null;
  declare readonly deletedAt: Date | null;
  declare readonly deletedBy: string | null;
  declare readonly deletionSentAt: Date | null;
  declare readonly editedAt: Date | null;
  declare readonly editedByOwner: boolean;
  declare readonly sentComment: string | null;
  declare readonly sentShape: MarkShape | null;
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
    source: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'owner' },
    authorEmail: { type: DataTypes.TEXT, allowNull: true },
    authorName: { type: DataTypes.TEXT, allowNull: true },
    guestId: { type: DataTypes.TEXT, allowNull: true },
    shareId: { type: DataTypes.UUID, allowNull: true },
    submissionId: { type: DataTypes.TEXT, allowNull: true },
    deletedAt: { type: DataTypes.DATE, allowNull: true },
    deletedBy: { type: DataTypes.TEXT, allowNull: true },
    deletionSentAt: { type: DataTypes.DATE, allowNull: true },
    editedAt: { type: DataTypes.DATE, allowNull: true },
    editedByOwner: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    sentComment: { type: DataTypes.TEXT, allowNull: true },
    sentShape: { type: DataTypes.JSONB, allowNull: true },
  },
  { modelName: 'ArtifactMark', tableName: 'artifactMarks', timestamps: false, sequelize },
);
