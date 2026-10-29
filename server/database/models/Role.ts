import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { RoleAttributes, RoleCreationAttributes } from '../../../shared/validation/Role';

export default class Role
  extends Model<RoleAttributes, RoleCreationAttributes>
  implements RoleAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Role.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    // Unique per user ignoring case: the index on (userId, lower(name)) in migration 25.
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    createdAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
    updatedAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    modelName: 'Role', // Explicit modelName prevents minification issues in bundled code
    tableName: 'roles',
    timestamps: true,
    sequelize,
  },
);
