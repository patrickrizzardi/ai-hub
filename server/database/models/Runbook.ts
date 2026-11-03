/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  RunbookAttributes,
  RunbookCreationAttributes,
} from '../../../shared/validation/Runbook';

export default class Runbook
  extends Model<RunbookAttributes, RunbookCreationAttributes>
  implements RunbookAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number | null;
  declare readonly name: string;
  declare readonly description: string;
  declare readonly content: string;
  declare readonly headerTokens: number | null;
  declare readonly contentTokens: number | null;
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
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The project the runbook belongs to, null for a global one; the key carries userId and cascades
    // a project's delete to its items (migration 65, library/agentLibrary.ts reachesSession).
    projectId: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    // Unique per user, not globally: (userId, name) in the migration.
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    description: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    content: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    // Null until measured; the database nulls them when the text changes (migration 16).
    headerTokens: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    contentTokens: {
      type: DataTypes.INTEGER,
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
    modelName: 'Runbook', // Explicit modelName prevents minification issues in bundled code
    tableName: 'runbooks',
    timestamps: true,
    sequelize,
  },
);
