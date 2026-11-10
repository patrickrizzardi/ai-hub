import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// One user's org settings (migration 82): the verifier agents the org allows. No row reads as the
// defaults; the row is created on first write.
export interface OrgSettingsAttributes {
  userId: number;
  verifierAgentIds: Array<number>;
  createdAt: Date;
  updatedAt: Date;
}

export default class OrgSettings
  extends Model<
    OrgSettingsAttributes,
    Pick<OrgSettingsAttributes, 'userId'> & Partial<OrgSettingsAttributes>
  >
  implements OrgSettingsAttributes
{
  declare readonly userId: number;
  declare readonly verifierAgentIds: Array<number>;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

OrgSettings.init(
  {
    userId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    verifierAgentIds: {
      type: DataTypes.ARRAY(DataTypes.BIGINT),
      allowNull: false,
      defaultValue: [],
    },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'OrgSettings', // Explicit modelName prevents minification issues in bundled code
    tableName: 'orgSettings',
    timestamps: true,
    sequelize,
  },
);
