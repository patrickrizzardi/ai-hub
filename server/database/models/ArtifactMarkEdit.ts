import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { MarkShape } from '../../../shared/validation/Artifact';

export type MarkEditKind = 'edit' | 'delete' | 'undelete';

export interface ArtifactMarkEditRow {
  id: number;
  markId: number;
  kind: MarkEditKind;
  actor: string;
  shareId: string | null;
  submissionId: string | null;
  comment: string | null;
  shape: MarkShape | null;
  at: Date;
  applied: boolean;
  refusal: string | null;
  createdAt: Date;
}

export default class ArtifactMarkEdit
  extends Model<ArtifactMarkEditRow, Partial<ArtifactMarkEditRow>>
  implements ArtifactMarkEditRow
{
  declare readonly id: number;
  declare readonly markId: number;
  declare readonly kind: MarkEditKind;
  declare readonly actor: string;
  declare readonly shareId: string | null;
  declare readonly submissionId: string | null;
  declare readonly comment: string | null;
  declare readonly shape: MarkShape | null;
  declare readonly at: Date;
  declare readonly applied: boolean;
  declare readonly refusal: string | null;
  declare readonly createdAt: Date;
}

ArtifactMarkEdit.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    markId: { type: DataTypes.BIGINT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: false },
    actor: { type: DataTypes.TEXT, allowNull: false },
    shareId: { type: DataTypes.UUID, allowNull: true },
    submissionId: { type: DataTypes.TEXT, allowNull: true },
    comment: { type: DataTypes.TEXT, allowNull: true },
    shape: { type: DataTypes.JSONB, allowNull: true },
    at: { type: DataTypes.DATE, allowNull: false },
    applied: { type: DataTypes.BOOLEAN, allowNull: false },
    refusal: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'ArtifactMarkEdit', tableName: 'artifactMarkEdits', timestamps: false, sequelize },
);
