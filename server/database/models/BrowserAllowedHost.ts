import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { BrowserAllowedHostAttributes } from '../../../shared/validation/BrowserAllowedHost';

export default class BrowserAllowedHost
  extends Model<
    BrowserAllowedHostAttributes,
    Omit<BrowserAllowedHostAttributes, 'id' | 'createdAt' | 'updatedAt'>
  >
  implements BrowserAllowedHostAttributes
{
  declare readonly id: number;
  declare readonly projectId: number;
  declare readonly userId: number;
  declare readonly host: string;
  declare readonly port: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

BrowserAllowedHost.init(
  {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    host: { type: DataTypes.TEXT, allowNull: false },
    port: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 443 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'BrowserAllowedHost',
    tableName: 'browserAllowedHosts',
    timestamps: true,
    sequelize,
  },
);
