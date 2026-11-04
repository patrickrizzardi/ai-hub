import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// The services' one hub-wide settings row (migration 73): a nullable column per setting, null when
// not stored (modules/services/settings.ts).
export interface ServicesSettingsAttributes {
  id: number;
  idleMinutes: number | null;
  updatedAt: Date;
}

export default class ServicesSettings
  extends Model<ServicesSettingsAttributes, Partial<ServicesSettingsAttributes>>
  implements ServicesSettingsAttributes
{
  declare readonly id: number;
  declare readonly idleMinutes: number | null;
  declare readonly updatedAt: Date;
}

ServicesSettings.init(
  {
    id: { type: DataTypes.SMALLINT, primaryKey: true },
    idleMinutes: { type: DataTypes.INTEGER, allowNull: true },
    updatedAt: { type: DataTypes.DATE, allowNull: false },
  },
  {
    modelName: 'ServicesSettings', // Explicit modelName prevents minification issues in bundled code
    tableName: 'servicesSettings',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
