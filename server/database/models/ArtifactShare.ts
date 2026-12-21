import { DataTypes, Model } from 'sequelize';
import type { ShareAccessKind, ShareMarksSetting } from '../../../shared/validation/ArtifactShare';
import { sequelize } from '.';

export interface ArtifactShareRow {
  id: string;
  linkId: string;
  artifactId: string;
  userId: number;
  access: ShareAccessKind;
  emails: Array<string>;
  marks: ShareMarksSetting;
  lastIntakeError: string | null;
  pinnedVersion: number | null;
  publishedVersion: number | null;
  lastPublishError: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export default class ArtifactShare
  extends Model<ArtifactShareRow, Partial<ArtifactShareRow>>
  implements ArtifactShareRow
{
  declare readonly id: string;
  declare readonly linkId: string;
  declare readonly artifactId: string;
  declare readonly userId: number;
  declare readonly access: ShareAccessKind;
  declare readonly emails: Array<string>;
  declare readonly marks: ShareMarksSetting;
  declare readonly lastIntakeError: string | null;
  declare readonly pinnedVersion: number | null;
  declare readonly publishedVersion: number | null;
  declare readonly lastPublishError: string | null;
  declare readonly expiresAt: Date | null;
  declare readonly revokedAt: Date | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

ArtifactShare.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    linkId: { type: DataTypes.TEXT, allowNull: false },
    artifactId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    access: { type: DataTypes.TEXT, allowNull: false },
    emails: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
    marks: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'hidden' },
    lastIntakeError: { type: DataTypes.TEXT, allowNull: true },
    pinnedVersion: { type: DataTypes.INTEGER, allowNull: true },
    publishedVersion: { type: DataTypes.INTEGER, allowNull: true },
    lastPublishError: { type: DataTypes.TEXT, allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    revokedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'ArtifactShare', tableName: 'artifactShares', timestamps: true, sequelize },
);
