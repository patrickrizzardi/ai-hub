import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Optional } from '../../../shared/utils/Optional';
import type { OrgOwnerLineAttributes } from '../../../shared/validation/Org';

// A line from the chart's owner to one seat of the user's org chart (migration 47;
// shared/validation/Org.ts).
export default class OrgOwnerLine
  extends Model<
    OrgOwnerLineAttributes,
    Optional<OrgOwnerLineAttributes, 'id' | 'createdAt' | 'updatedAt'>
  >
  implements OrgOwnerLineAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly seatId: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

OrgOwnerLine.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, a composite foreign key to orgSeats (id, userId), so the seat is the user's;
    // unique, so a seat has at most one owner line
    seatId: { type: DataTypes.BIGINT, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'OrgOwnerLine', // Explicit modelName prevents minification issues in bundled code
    tableName: 'orgOwnerLines',
    timestamps: true,
    sequelize,
  },
);
