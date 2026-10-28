/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import type { ModelAttributeColumnOptions } from 'sequelize';
import { sequelize } from '.';
import type { UsageAttributes, UsageCreationAttributes } from '../../../shared/validation/Usage';

// A function, not a shared object: Sequelize mutates each attribute definition it is given.
const count = (): ModelAttributeColumnOptions => ({ type: DataTypes.INTEGER, allowNull: false });

export default class Usage
  extends Model<UsageAttributes, UsageCreationAttributes>
  implements UsageAttributes
{
  declare readonly id: number;
  declare readonly accountId: number;
  declare readonly sessionId: string;
  declare readonly model: UsageAttributes['model'];
  declare readonly resultUuid: string;
  declare readonly inputTokens: number;
  declare readonly outputTokens: number;
  declare readonly cacheReadTokens: number;
  declare readonly cacheCreationTokens: number;
  declare readonly costMicros: number;
  declare readonly thinkingTokens: number;
  declare readonly webSearchRequests: number;
  declare readonly durationMs: number;
  declare readonly durationApiMs: number;
  declare readonly ttftMs: number | null;
  declare readonly numTurns: number;
  declare readonly terminalReason: string | null;
  declare readonly isError: boolean;
  declare readonly createdAt: Date;
}

Usage.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    accountId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'accounts', key: 'id' },
      onDelete: 'CASCADE',
    },
    sessionId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'sessions', key: 'id' },
      onDelete: 'CASCADE',
    },
    model: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    resultUuid: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    inputTokens: count(),
    outputTokens: count(),
    cacheReadTokens: count(),
    cacheCreationTokens: count(),
    costMicros: count(),
    thinkingTokens: count(),
    webSearchRequests: count(),
    durationMs: count(),
    durationApiMs: count(),
    ttftMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    numTurns: count(),
    terminalReason: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    isError: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
    },
    createdAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    modelName: 'Usage', // Explicit modelName prevents minification issues in bundled code
    tableName: 'usage',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
