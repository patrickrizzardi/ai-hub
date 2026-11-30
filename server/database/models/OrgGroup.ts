import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Optional } from '../../../shared/utils/Optional';
import type { OrgGroupAttributes } from '../../../shared/validation/Org';

// A named box round some seats of a user's org chart (migration 130; shared/validation/Org.ts).
export default class OrgGroup
  extends Model<OrgGroupAttributes, Optional<OrgGroupAttributes, 'id' | 'createdAt' | 'updatedAt'>>
  implements OrgGroupAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

OrgGroup.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // unique per user ignoring case: the index over lower(name), not a column key
    name: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'OrgGroup', // Explicit modelName prevents minification issues in bundled code
    tableName: 'orgGroups',
    timestamps: true,
    sequelize,
  },
);
