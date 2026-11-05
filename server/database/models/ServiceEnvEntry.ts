import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { EnvValueKind } from '../../../shared/validation/ServiceAttachment';

// One environment variable a service attachment owns (migration 75, ServiceAttachment.ts).
export interface ServiceEnvEntryAttributes {
  id: number;
  attachmentId: number;
  projectId: number;
  envName: string;
  carries: EnvValueKind;
  // for a database or a url: which of the attachment's databases; null for the rest
  databaseId: number | null;
  // one of the six an attachment is made with, whose kind never changes; false for an extra
  isDefault: boolean;
  // what the Secrets page calls an extra, null for the defaults
  label: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export default class ServiceEnvEntry
  extends Model<
    ServiceEnvEntryAttributes,
    Omit<ServiceEnvEntryAttributes, 'id' | 'createdAt' | 'updatedAt'>
  >
  implements ServiceEnvEntryAttributes
{
  declare readonly id: number;
  declare readonly attachmentId: number;
  declare readonly projectId: number;
  declare readonly envName: string;
  declare readonly carries: EnvValueKind;
  declare readonly databaseId: number | null;
  declare readonly isDefault: boolean;
  declare readonly label: string | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

ServiceEnvEntry.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    attachmentId: { type: DataTypes.BIGINT, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    envName: { type: DataTypes.TEXT, allowNull: false },
    carries: { type: DataTypes.TEXT, allowNull: false },
    databaseId: { type: DataTypes.BIGINT, allowNull: true },
    isDefault: { type: DataTypes.BOOLEAN, allowNull: false },
    label: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ServiceEnvEntry', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serviceEnvEntries',
    timestamps: true,
    sequelize,
  },
);
