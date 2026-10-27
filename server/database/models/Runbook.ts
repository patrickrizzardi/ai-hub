/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { RunbookAttributes, RunbookCreationAttributes } from '../../../shared/types/Runbook';

export default class Runbook
  extends Model<RunbookAttributes, RunbookCreationAttributes>
  implements RunbookAttributes
{
  declare readonly id: number;
  declare readonly name: string;
  declare readonly description: string;
  declare readonly content: string;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Runbook.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    description: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    content: {
      type: DataTypes.TEXT,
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
    modelName: 'Runbook', // Explicit modelName prevents minification issues in bundled code
    tableName: 'runbooks',
    timestamps: true,
    sequelize,
  },
);
