import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * The owner's settings for one catalog service (migration 74): null, or no row at all, means the
 * definition's default applies (modules/services/settings.ts).
 */
export interface ServiceSettingAttributes {
  service: string;
  enabled: boolean | null;
  allowedVersions: Array<string> | null;
  updatedAt: Date;
}

export default class ServiceSetting
  extends Model<ServiceSettingAttributes, Partial<ServiceSettingAttributes>>
  implements ServiceSettingAttributes
{
  declare readonly service: string;
  declare readonly enabled: boolean | null;
  declare readonly allowedVersions: Array<string> | null;
  declare readonly updatedAt: Date;
}

ServiceSetting.init(
  {
    service: { type: DataTypes.TEXT, primaryKey: true },
    enabled: { type: DataTypes.BOOLEAN, allowNull: true },
    allowedVersions: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: true },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ServiceSetting', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serviceSettings',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
