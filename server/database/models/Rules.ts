/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { RuleAttributes, RuleCreationAttributes } from '../../../shared/validation/Rule';

export default class Rule
  extends Model<RuleAttributes, RuleCreationAttributes>
  implements RuleAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number | null;
  declare readonly name: string;
  declare readonly description: string;
  declare readonly content: string;
  declare readonly trigger: RuleAttributes['trigger'];
  declare readonly headerTokens: number | null;
  declare readonly contentTokens: number | null;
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
    // The project the rule belongs to, null for a global one; the key carries userId and cascades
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
    trigger: {
      type: DataTypes.JSONB,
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
    modelName: 'Rule', // Explicit modelName prevents minification issues in bundled code
    tableName: 'rules',
    timestamps: true,
    sequelize,
  },
);
