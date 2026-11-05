import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * The owner's switch for one catalog toolchain (migration 78); no row means off
 * (modules/toolchains/settings.ts). updatedAt moves with every change to the toolchain's settings,
 * its allowed versions included.
 */
export interface ToolchainSettingAttributes {
  toolchain: string;
  enabled: boolean;
  updatedAt: Date;
}

export default class ToolchainSetting
  extends Model<ToolchainSettingAttributes, Partial<ToolchainSettingAttributes>>
  implements ToolchainSettingAttributes
{
  declare readonly toolchain: string;
  declare readonly enabled: boolean;
  declare readonly updatedAt: Date;
}

ToolchainSetting.init(
  {
    toolchain: { type: DataTypes.TEXT, primaryKey: true },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ToolchainSetting', // Explicit modelName prevents minification issues in bundled code
    tableName: 'toolchainSettings',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
