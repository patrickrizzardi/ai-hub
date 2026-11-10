import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { CapPeriod } from '../../../shared/planning/strategic';

// One user's org settings (migrations 82 and 91): the verifier agents the org allows, and the
// owner's spend cap (hundredths of its currency per period; 0: no cap set, so nothing may be
// committed). No row reads as the defaults; the row is created on first write.
export interface OrgSettingsAttributes {
  userId: number;
  verifierAgentIds: Array<number>;
  spendCapCents: number;
  spendCapCurrency: string | null;
  spendCapPeriod: CapPeriod | null;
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
  declare readonly spendCapCents: number;
  declare readonly spendCapCurrency: string | null;
  declare readonly spendCapPeriod: CapPeriod | null;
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
    spendCapCents: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
    spendCapCurrency: { type: DataTypes.TEXT, allowNull: true },
    spendCapPeriod: { type: DataTypes.TEXT, allowNull: true },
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
