import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ArtifactKind } from '../../../shared/validation/Artifact';

// `kind` and `content` are null exactly when `removed` is true (the database checks it).
export interface ArtifactFrameRevisionRow {
  frameId: string;
  version: number;
  artifactId: string;
  userId: number;
  label: string;
  kind: ArtifactKind | null;
  content: string | null;
  removed: boolean;
}

export default class ArtifactFrameRevision
  extends Model<ArtifactFrameRevisionRow, Partial<ArtifactFrameRevisionRow>>
  implements ArtifactFrameRevisionRow
{
  declare readonly frameId: string;
  declare readonly version: number;
  declare readonly artifactId: string;
  declare readonly userId: number;
  declare readonly label: string;
  declare readonly kind: ArtifactKind | null;
  declare readonly content: string | null;
  declare readonly removed: boolean;
}

ArtifactFrameRevision.init(
  {
    frameId: { type: DataTypes.UUID, primaryKey: true },
    version: { type: DataTypes.INTEGER, primaryKey: true },
    artifactId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    label: { type: DataTypes.TEXT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: true },
    content: { type: DataTypes.TEXT, allowNull: true },
    removed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  // a revision is never changed, so no timestamps: its version's createdAt says when
  {
    modelName: 'ArtifactFrameRevision',
    tableName: 'artifactFrameRevisions',
    timestamps: false,
    sequelize,
  },
);
