import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * A user's SSH switch (migration 102, modules/hostAccess/sshSwitch.ts): with it off, no server tool
 * of theirs runs and their grants are kept but inactive. No row means off.
 */
export interface ServerSettingsAttributes {
  userId: number;
  sshEnabled: boolean;
  updatedAt: Date;
}

export default class ServerSettings
  extends Model<ServerSettingsAttributes, Partial<ServerSettingsAttributes>>
  implements ServerSettingsAttributes
{
  declare readonly userId: number;
  declare readonly sshEnabled: boolean;
  declare readonly updatedAt: Date;
}

ServerSettings.init(
  {
    userId: { type: DataTypes.BIGINT, primaryKey: true },
    sshEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ServerSettings', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serverSettings',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
