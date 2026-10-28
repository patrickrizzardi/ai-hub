/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { UserAttributes, UserCreationAttributes } from '../../../shared/validation/User';

export default class User
  extends Model<UserAttributes, UserCreationAttributes>
  implements UserAttributes
{
  declare readonly id: number;
  declare readonly email: string;
  declare readonly password: string;
  declare readonly name: string;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

User.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    email: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    password: {
      type: DataTypes.STRING,
      allowNull: false,
    },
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
    modelName: 'User', // Explicit modelName prevents minification issues in bundled code
    tableName: 'users',
    timestamps: true,
    sequelize,
    defaultScope: {
      attributes: {
        exclude: ['password'],
      },
    },
  },
);
