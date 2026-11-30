import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Optional } from '../../../shared/utils/Optional';
import type { OrgSeatAttributes } from '../../../shared/validation/Org';

// An agent definition placed in a user's org chart (migration 35; shared/validation/Org.ts).
export default class OrgSeat
  extends Model<
    OrgSeatAttributes,
    Optional<
      OrgSeatAttributes,
      'id' | 'maxRunning' | 'x' | 'y' | 'groupId' | 'createdAt' | 'updatedAt'
    >
  >
  implements OrgSeatAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly agentId: number;
  declare readonly maxRunning: number | null;
  declare readonly x: number | null;
  declare readonly y: number | null;
  declare readonly groupId: number | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

OrgSeat.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, a composite foreign key to agents (id, userId), so the agent is the user's
    agentId: { type: DataTypes.BIGINT, allowNull: false, unique: true },
    maxRunning: { type: DataTypes.INTEGER, allowNull: true },
    x: { type: DataTypes.DOUBLE, allowNull: true },
    y: { type: DataTypes.DOUBLE, allowNull: true },
    // with userId, a composite foreign key to orgGroups (id, userId), ON DELETE SET NULL (migration
    // 130); a seat is in at most one group
    groupId: { type: DataTypes.BIGINT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'OrgSeat', // Explicit modelName prevents minification issues in bundled code
    tableName: 'orgSeats',
    timestamps: true,
    sequelize,
  },
);
