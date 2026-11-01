import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Optional } from '../../../shared/utils/Optional';
import type { OrgLineAttributes, OrgLineKind } from '../../../shared/validation/Org';

// A delegate or consult line between two seats of a user's org chart (migration 35;
// shared/validation/Org.ts).
export default class OrgLine
  extends Model<
    OrgLineAttributes,
    Optional<OrgLineAttributes, 'id' | 'backBrief' | 'closingChecklist' | 'createdAt' | 'updatedAt'>
  >
  implements OrgLineAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly fromSeatId: number;
  declare readonly toSeatId: number;
  declare readonly kind: OrgLineKind;
  declare readonly backBrief: boolean;
  declare readonly closingChecklist: boolean;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

OrgLine.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // each with userId, a composite foreign key to orgSeats (id, userId), so both ends are the user's
    fromSeatId: { type: DataTypes.BIGINT, allowNull: false },
    toSeatId: { type: DataTypes.BIGINT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: false },
    backBrief: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    closingChecklist: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'OrgLine', // Explicit modelName prevents minification issues in bundled code
    tableName: 'orgLines',
    timestamps: true,
    sequelize,
  },
);
