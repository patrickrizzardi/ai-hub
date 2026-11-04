/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  AccountAttributes,
  AccountCreationAttributes,
} from '../../../shared/validation/Account';

export default class Account
  extends Model<AccountAttributes, AccountCreationAttributes>
  implements AccountAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly isDefault: boolean;
  declare readonly secretId: number | null;
  declare readonly weeklyReset: Date;
  declare readonly planLimits: AccountAttributes['planLimits'];
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Account.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: {
        key: 'id',
        model: 'users',
      },
      onDelete: 'CASCADE',
    },
    // unique per user (migration 66)
    name: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    // at most one per user, held by a partial unique index; flipped by modules/secrets/accounts.ts
    isDefault: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // its token, a 'model' secret; with userId a composite foreign key, so the secret is the user's
    secretId: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    weeklyReset: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    planLimits: {
      type: DataTypes.JSONB,
      allowNull: true,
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
    modelName: 'Account', // Explicit modelName prevents minification issues in bundled code
    tableName: 'accounts',
    timestamps: true,
    sequelize,
  },
);
