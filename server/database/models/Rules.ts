/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { RuleAttributes, RuleCreationAttributes } from '../../../shared/types/Rule';

export default class Rule
  extends Model<RuleAttributes, RuleCreationAttributes>
  implements RuleAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly content: string;
  declare readonly trigger: RuleAttributes['trigger'];
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Rule.init(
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
    content: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    trigger: {
      type: DataTypes.JSONB,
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
    modelName: 'Rule', // Explicit modelName prevents minification issues in bundled code
    tableName: 'rules',
    timestamps: true,
    sequelize,
  },
);
