import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * One version the owner allows for a toolchain (migration 78), in its definition's canonical form.
 * verified: whether its vendor listed it when it was added, or an install has proved it since.
 */
export interface ToolchainVersionAttributes {
  toolchain: string;
  version: string;
  verified: boolean;
  addedAt: Date;
}

export default class ToolchainVersion
  extends Model<ToolchainVersionAttributes, Partial<ToolchainVersionAttributes>>
  implements ToolchainVersionAttributes
{
  declare readonly toolchain: string;
  declare readonly version: string;
  declare readonly verified: boolean;
  declare readonly addedAt: Date;
}

ToolchainVersion.init(
  {
    toolchain: { type: DataTypes.TEXT, primaryKey: true },
    version: { type: DataTypes.TEXT, primaryKey: true },
    verified: { type: DataTypes.BOOLEAN, allowNull: false },
    addedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ToolchainVersion', // Explicit modelName prevents minification issues in bundled code
    tableName: 'toolchainVersions',
    timestamps: false,
    sequelize,
  },
);
